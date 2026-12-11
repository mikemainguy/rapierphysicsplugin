import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { WebSocket } from 'ws';
import {
  MessageType,
  encodeMessage,
  decodeServerMessage,
  encodeMeshBinary,
  encodeGeometryDef,
  encodeMeshRef,
  encodeTextureDef,
  encodeMaterialDef,
  encodePBRMaterialDef,
} from '@rapierphysicsplugin/shared';
import type {
  BodyDescriptor,
  ClientMessage,
  ConstraintDescriptor,
  RoomJoinedMessage,
  ServerMessage,
} from '@rapierphysicsplugin/shared';
import { PhysicsServer } from '../server.js';
import { silentLogger } from '../logger.js';
import { ClientConnection } from '../client-connection.js';


/** A raw WebSocket client that records every decoded server message. */
class TestClient {
  readonly received: ServerMessage[] = [];
  readonly raw: Uint8Array[] = [];
  private waiters: Array<{ match: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }> = [];

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data: Buffer) => {
      const buf = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      this.raw.push(new Uint8Array(buf));
      let msg: ServerMessage;
      try {
        msg = decodeServerMessage(buf);
      } catch {
        return; // binary asset messages are checked through `raw`
      }
      this.received.push(msg);
      this.waiters = this.waiters.filter((w) => {
        if (w.match(msg)) { w.resolve(msg); return false; }
        return true;
      });
    });
  }

  static connect(port: number): Promise<TestClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://localhost:${port}`);
      ws.on('open', () => resolve(new TestClient(ws)));
      ws.on('error', reject);
    });
  }

  send(msg: ClientMessage): void {
    this.ws.send(encodeMessage(msg));
  }

  sendRaw(bytes: Uint8Array): void {
    this.ws.send(bytes);
  }

  /** Resolve with the first message (already received or future) matching `type` and `match`. */
  waitFor<T extends ServerMessage>(type: MessageType, match: (m: T) => boolean = () => true, timeoutMs = 3000): Promise<T> {
    const pred = (m: ServerMessage) => m.type === type && match(m as T);
    const existing = this.received.find(pred);
    if (existing) return Promise.resolve(existing as T);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${type}`)), timeoutMs);
      this.waiters.push({ match: pred, resolve: (m) => { clearTimeout(timer); resolve(m as T); } });
    });
  }

  /** Wait long enough for the server to have handled anything already sent. */
  async settle(ms = 50): Promise<void> {
    await new Promise((r) => setTimeout(r, ms));
  }

  count(type: MessageType): number {
    return this.received.filter((m) => m.type === type).length;
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      if (this.ws.readyState === WebSocket.CLOSED) return resolve();
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

const box = (id: string, extra: Partial<BodyDescriptor> = {}): BodyDescriptor => ({
  id,
  shape: { type: 'box', params: { halfExtents: { x: 0.5, y: 0.5, z: 0.5 } } },
  motionType: 'static',
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
  ...extra,
});

describe('PhysicsServer message handling', () => {
  let server: PhysicsServer;
  let clients: TestClient[];

  beforeAll(async () => {
    await RAPIER.init();
  });

  beforeEach(async () => {
    server = new PhysicsServer(RAPIER, { logger: silentLogger });
    await server.start(0); // OS-assigned port: no clashes with other test files
    clients = [];
  });

  afterEach(async () => {
    await Promise.all(clients.map((c) => c.close()));
    server.stop();
  });

  async function client(): Promise<TestClient> {
    const c = await TestClient.connect(server.port!);
    clients.push(c);
    return c;
  }

  /** Two clients in the same room, joined and ready. */
  async function twoInRoom(roomId = 'room', initialBodies: BodyDescriptor[] = []) {
    const a = await client();
    const b = await client();
    a.send({ type: MessageType.CREATE_ROOM, roomId, initialBodies });
    await a.waitFor(MessageType.ROOM_CREATED);
    a.send({ type: MessageType.JOIN_ROOM, roomId });
    b.send({ type: MessageType.JOIN_ROOM, roomId });
    const joinedA = await a.waitFor<RoomJoinedMessage>(MessageType.ROOM_JOINED);
    await b.waitFor(MessageType.ROOM_JOINED);
    return { a, b, aId: joinedA.clientId };
  }

  describe('rooms', () => {
    it('rejects creating a room that already exists', async () => {
      const c = await client();
      c.send({ type: MessageType.CREATE_ROOM, roomId: 'dup', initialBodies: [] });
      await c.waitFor(MessageType.ROOM_CREATED);
      c.send({ type: MessageType.CREATE_ROOM, roomId: 'dup', initialBodies: [] });
      const err = await c.waitFor(MessageType.ERROR);
      expect((err as { message: string }).message).toContain('already exists');
    });

    it('answers clock sync requests with the client timestamp echoed', async () => {
      const c = await client();
      c.send({ type: MessageType.CLOCK_SYNC_REQUEST, clientTimestamp: 12345 } as ClientMessage);
      const res = await c.waitFor(MessageType.CLOCK_SYNC_RESPONSE);
      expect(res).toMatchObject({ clientTimestamp: 12345 });
      expect((res as { serverTimestamp: number }).serverTimestamp).toBeGreaterThan(0);
    });

    it('moves a client between rooms when it joins a second one', async () => {
      const c = await client();
      c.send({ type: MessageType.CREATE_ROOM, roomId: 'r1', initialBodies: [] });
      c.send({ type: MessageType.CREATE_ROOM, roomId: 'r2', initialBodies: [] });
      await c.waitFor<{ type: MessageType; roomId: string } & ServerMessage>(MessageType.ROOM_CREATED, (m) => m.roomId === 'r2');
      c.send({ type: MessageType.JOIN_ROOM, roomId: 'r1' });
      await c.waitFor<RoomJoinedMessage>(MessageType.ROOM_JOINED, (m) => m.roomId === 'r1');
      c.send({ type: MessageType.JOIN_ROOM, roomId: 'r2' });
      await c.waitFor<RoomJoinedMessage>(MessageType.ROOM_JOINED, (m) => m.roomId === 'r2');

      expect(server.getRoomManager().getRoom('r1')!.clientCount).toBe(0);
      expect(server.getRoomManager().getRoom('r2')!.clientCount).toBe(1);
    });

    it('LEAVE_ROOM removes the client from the room', async () => {
      const { a } = await twoInRoom();
      a.send({ type: MessageType.LEAVE_ROOM } as ClientMessage);
      await a.settle();
      expect(server.getRoomManager().getRoom('room')!.clientCount).toBe(1);
    });
  });

  describe('messages before joining a room are ignored', () => {
    it.each([
      ['ADD_BODY', { type: MessageType.ADD_BODY, body: box('x') }],
      ['REMOVE_BODY', { type: MessageType.REMOVE_BODY, bodyId: 'x' }],
      ['UPDATE_BODY', { type: MessageType.UPDATE_BODY, bodyId: 'x', updates: { isTrigger: true } }],
      ['START_SIMULATION', { type: MessageType.START_SIMULATION }],
      ['ADD_CONSTRAINT', { type: MessageType.ADD_CONSTRAINT, constraint: { id: 'c', type: 'lock', bodyIdA: 'a', bodyIdB: 'b' } }],
      ['SHAPE_CAST_REQUEST', { type: MessageType.SHAPE_CAST_REQUEST, request: { queryId: 1, shape: { type: 'sphere', params: { radius: 1 } }, startPosition: { x: 0, y: 0, z: 0 }, endPosition: { x: 1, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } }],
    ] as Array<[string, ClientMessage]>)('%s', async (_name, msg) => {
      const c = await client();
      c.send(msg);
      await c.settle();
      expect(c.received).toEqual([]);
    });
  });

  describe('bodies', () => {
    it('ADD_BODY is broadcast to everyone in the room with a body index', async () => {
      const { a, b } = await twoInRoom();
      a.send({ type: MessageType.ADD_BODY, body: box('b1') });
      const atA = await a.waitFor(MessageType.ADD_BODY);
      const atB = await b.waitFor(MessageType.ADD_BODY);
      expect(atA).toMatchObject({ body: { id: 'b1' } });
      expect(typeof (atB as { bodyIndex?: number }).bodyIndex).toBe('number');
    });

    it('a refused ADD_BODY is logged as an error, with the client and the body', async () => {
      const errors: Array<{ fields: Record<string, unknown>; msg?: string }> = [];
      server.stop();
      server = new PhysicsServer(RAPIER, {
        logger: { ...silentLogger, error: (fields: object | string, msg?: string) => { errors.push({ fields: fields as Record<string, unknown>, msg }); } },
      });
      await server.start(0);
      const { a } = await twoInRoom();
      const id = 'x'.repeat(256);
      a.send({ type: MessageType.ADD_BODY, body: box(id) });
      await a.waitFor(MessageType.ERROR);
      expect(errors).toHaveLength(1);
      expect(errors[0].msg).toBe('add body failed');
      expect(errors[0].fields.bodyId).toBe(id);
      expect(typeof errors[0].fields.clientId).toBe('string');
      expect((errors[0].fields.err as Error).message).toMatch(/limit is 255 bytes/);
    });

    it('SET_FLUID with settings that are not valid returns an error to the sender, and the room carries on', async () => {
      const { a, b } = await twoInRoom();
      a.send({ type: MessageType.SET_FLUID, target: 'medium', settings: { density: -1 } });
      const err = await a.waitFor<{ type: MessageType.ERROR; message: string } & ServerMessage>(MessageType.ERROR);
      expect(err.message).not.toBe('Invalid message format');
      expect(err.message).toMatch(/density/i);
      expect(b.count(MessageType.ERROR)).toBe(0);
      a.send({ type: MessageType.ADD_BODY, body: box('after') });
      await b.waitFor(MessageType.ADD_BODY);
    });

    it('ADD_BODY with an id over 255 bytes is refused with an ERROR; 255 bytes is accepted', async () => {
      const { a, b } = await twoInRoom();
      a.send({ type: MessageType.ADD_BODY, body: box('日'.repeat(86)) }); // 258 bytes
      const err = await a.waitFor<{ type: MessageType.ERROR; message: string } & ServerMessage>(MessageType.ERROR);
      expect(err.message).toMatch(/Body id is 258 bytes.*limit is 255 bytes/);

      const longest = 'x'.repeat(255);
      a.send({ type: MessageType.ADD_BODY, body: box(longest) });
      await b.waitFor(MessageType.ADD_BODY, (m: ServerMessage) => (m as { body: BodyDescriptor }).body.id === longest);
      expect(b.count(MessageType.ADD_BODY)).toBe(1); // the refused body reached nobody
      expect(server.getRoomManager().getRoom('room')!.physicsWorld.hasBody(longest)).toBe(true);
    });

    it('a late joiner receives existing bodies in ROOM_JOINED', async () => {
      const { a } = await twoInRoom();
      a.send({ type: MessageType.ADD_BODY, body: box('b1') });
      await a.waitFor(MessageType.ADD_BODY);

      const late = await client();
      late.send({ type: MessageType.JOIN_ROOM, roomId: 'room' });
      const joined = await late.waitFor<RoomJoinedMessage>(MessageType.ROOM_JOINED);
      expect(joined.bodies?.map((b) => b.id)).toEqual(['b1']);
      expect(joined.bodyIdMap).toHaveProperty('b1');
    });

    it('rewrites a requested owner to the real sender to prevent spoofing', async () => {
      const { a, aId } = await twoInRoom();
      a.send({ type: MessageType.ADD_BODY, body: box('owned', { ownerId: 'someone-else' }) });
      await a.waitFor(MessageType.ADD_BODY);
      expect(server.getRoomManager().getRoom('room')!.getBodyOwner('owned')).toBe(aId);
    });

    it('removes a client\'s owned bodies when it disconnects and tells the others', async () => {
      const { a, b } = await twoInRoom();
      a.send({ type: MessageType.ADD_BODY, body: box('owned', { ownerId: 'me' }) });
      a.send({ type: MessageType.ADD_BODY, body: box('shared') });
      await b.waitFor(MessageType.ADD_BODY, (m) => (m as { body: BodyDescriptor }).body.id === 'shared');

      await a.close();
      const removed = await b.waitFor(MessageType.REMOVE_BODY);
      expect(removed).toMatchObject({ bodyId: 'owned' });
      await b.settle();
      expect(b.count(MessageType.REMOVE_BODY)).toBe(1); // the unowned body stays
    });

    it('REMOVE_BODY is broadcast to everyone in the room', async () => {
      const { a, b } = await twoInRoom();
      a.send({ type: MessageType.ADD_BODY, body: box('b1') });
      await b.waitFor(MessageType.ADD_BODY);
      b.send({ type: MessageType.REMOVE_BODY, bodyId: 'b1' });
      expect(await a.waitFor(MessageType.REMOVE_BODY)).toMatchObject({ bodyId: 'b1' });
    });

    describe('UPDATE_BODY', () => {
      type Updated = { type: MessageType.UPDATE_BODY; bodyId: string; updates: Record<string, unknown> } & ServerMessage;
      /** The server's collider for a body: sensor flag and its groups as [membership, collide]. */
      const collider = (id: string) => {
        const world = server.getRoomManager().getRoom('room')!.physicsWorld as unknown as { ctx: { colliderMap: Map<string, RAPIER.Collider[]> } };
        const c = world.ctx.colliderMap.get(id)![0];
        return { sensor: c.isSensor(), membership: c.collisionGroups() >>> 16, collide: c.collisionGroups() & 0xFFFF };
      };

      it('masks and isTrigger in ADD_BODY are applied; without them a body is in every group and solid', async () => {
        const { a, b } = await twoInRoom();
        a.send({ type: MessageType.ADD_BODY, body: box('plain') });
        a.send({ type: MessageType.ADD_BODY, body: box('set', { isTrigger: true, filterMembershipMask: 0b0100, filterCollideMask: 0x12340003 }) });
        await b.waitFor(MessageType.ADD_BODY, (m: ServerMessage) => (m as { body: BodyDescriptor }).body.id === 'set');
        expect(collider('plain')).toEqual({ sensor: false, membership: 0xFFFF, collide: 0xFFFF });
        expect(collider('set')).toEqual({ sensor: true, membership: 0b0100, collide: 0x0003 }); // bits 0-15 only
      });

      it('changes the body, is passed on to the other clients and not back to the sender', async () => {
        const { a, b } = await twoInRoom();
        a.send({ type: MessageType.ADD_BODY, body: box('b1', { filterMembershipMask: 0b01 }) });
        await b.waitFor(MessageType.ADD_BODY);
        a.send({ type: MessageType.UPDATE_BODY, bodyId: 'b1', updates: { isTrigger: true, filterCollideMask: 0b10 } });
        const atB = await b.waitFor<Updated>(MessageType.UPDATE_BODY);
        expect(atB).toMatchObject({ bodyId: 'b1', updates: { isTrigger: true, filterCollideMask: 0b10 } });
        expect(collider('b1')).toEqual({ sensor: true, membership: 0b01, collide: 0b10 }); // the membership it was added with is kept
        await a.settle();
        expect(a.count(MessageType.UPDATE_BODY)).toBe(0);

        b.send({ type: MessageType.UPDATE_BODY, bodyId: 'b1', updates: { isTrigger: false } });
        await a.waitFor<Updated>(MessageType.UPDATE_BODY);
        expect(collider('b1')).toEqual({ sensor: false, membership: 0b01, collide: 0b10 });
      });

      it('a client that joins later gets the body as it is now', async () => {
        const { a, b } = await twoInRoom();
        a.send({ type: MessageType.ADD_BODY, body: box('b1') });
        await b.waitFor(MessageType.ADD_BODY);
        a.send({ type: MessageType.UPDATE_BODY, bodyId: 'b1', updates: { isTrigger: true, filterMembershipMask: 0b100 } });
        await b.waitFor(MessageType.UPDATE_BODY);
        const late = await client();
        late.send({ type: MessageType.JOIN_ROOM, roomId: 'room' });
        const joined = await late.waitFor<{ bodies?: BodyDescriptor[] } & ServerMessage>(MessageType.ROOM_JOINED);
        expect(joined.bodies).toEqual([{ ...box('b1'), isTrigger: true, filterMembershipMask: 0b100 }]);
      });

      it('restarting the simulation puts an initial body back as the room was created', async () => {
        const { a, b } = await twoInRoom('room', [box('floor', { filterMembershipMask: 0b01 })]);
        a.send({ type: MessageType.UPDATE_BODY, bodyId: 'floor', updates: { isTrigger: true, filterMembershipMask: 0b10 } });
        await b.waitFor(MessageType.UPDATE_BODY);
        expect(collider('floor')).toEqual({ sensor: true, membership: 0b10, collide: 0xFFFF });
        a.send({ type: MessageType.START_SIMULATION });
        const started = await b.waitFor<{ bodies?: BodyDescriptor[] } & ServerMessage>(MessageType.SIMULATION_STARTED);
        expect(started.bodies).toEqual([box('floor', { filterMembershipMask: 0b01 })]);
        expect(collider('floor')).toEqual({ sensor: false, membership: 0b01, collide: 0xFFFF });
      });

      it.each([
        ['a mask that is not a number', { filterMembershipMask: 'all' }, /filterMembershipMask must be an integer/],
        ['a mask that is not whole', { filterCollideMask: 1.5 }, /filterCollideMask must be an integer/],
        ['isTrigger that is not a boolean', { isTrigger: 1 }, /isTrigger must be true or false/],
        ['updates that are not an object', 'solid', /must be an object/],
      ])('%s is refused with an error to the sender, and nothing changes', async (_label, updates, message) => {
        const { a, b } = await twoInRoom();
        a.send({ type: MessageType.ADD_BODY, body: box('b1') });
        await b.waitFor(MessageType.ADD_BODY);
        a.send({ type: MessageType.UPDATE_BODY, bodyId: 'b1', updates } as unknown as ClientMessage);
        const err = await a.waitFor<{ message: string } & ServerMessage>(MessageType.ERROR);
        expect(err.message).toMatch(message);
        await b.settle();
        expect(b.count(MessageType.UPDATE_BODY)).toBe(0);
        expect(collider('b1')).toEqual({ sensor: false, membership: 0xFFFF, collide: 0xFFFF });
      });

      it('a material update changes friction, restitution and combine rules, and late joiners get the body with it', async () => {
        const { a, b } = await twoInRoom();
        const material = (id: string) => {
          const world = server.getRoomManager().getRoom('room')!.physicsWorld as unknown as { ctx: { colliderMap: Map<string, RAPIER.Collider[]> } };
          const c = world.ctx.colliderMap.get(id)![0];
          return [c.friction(), c.restitution(), c.frictionCombineRule(), c.restitutionCombineRule()].map((n) => Math.round(n * 1000) / 1000);
        };
        const Rule = RAPIER.CoefficientCombineRule;
        a.send({ type: MessageType.ADD_BODY, body: box('b1', { friction: 0.2, restitution: 0.1, frictionCombine: 2 }) });
        await b.waitFor(MessageType.ADD_BODY);
        expect(material('b1')).toEqual([0.2, 0.1, Rule.Max, Rule.Max]);

        // No combine modes: back to the defaults. No restitution: it keeps its value.
        a.send({ type: MessageType.UPDATE_BODY, bodyId: 'b1', updates: { material: { friction: 0.7 } } });
        await b.waitFor(MessageType.UPDATE_BODY);
        expect(material('b1')).toEqual([0.7, 0.1, Rule.Min, Rule.Max]);
        const late = await client();
        late.send({ type: MessageType.JOIN_ROOM, roomId: 'room' });
        const joined = await late.waitFor<{ bodies?: BodyDescriptor[] } & ServerMessage>(MessageType.ROOM_JOINED);
        expect(joined.bodies).toEqual([box('b1', { friction: 0.7, restitution: 0.1 })]); // frictionCombine is gone

        a.send({ type: MessageType.UPDATE_BODY, bodyId: 'b1', updates: { material: { restitution: 0.5, restitutionCombine: 4 } } });
        await late.waitFor(MessageType.UPDATE_BODY);
        expect(material('b1')).toEqual([0.7, 0.5, Rule.Min, Rule.Multiply]);
      });

      it.each([
        ['negative friction', { material: { friction: -1 } }, /material.friction must be a number, 0 or more/],
        ['restitution that is not a number', { material: { restitution: 'high' } }, /material.restitution/],
        ['a combine mode out of range', { material: { frictionCombine: 9 } }, /material.frictionCombine must be a combine mode/],
        ['a material that is not an object', { material: 3 }, /material must be an object/],
      ])('%s is refused with an error to the sender', async (_label, updates, message) => {
        const { a, b } = await twoInRoom();
        a.send({ type: MessageType.ADD_BODY, body: box('b1') });
        await b.waitFor(MessageType.ADD_BODY);
        a.send({ type: MessageType.UPDATE_BODY, bodyId: 'b1', updates } as unknown as ClientMessage);
        const err = await a.waitFor<{ message: string } & ServerMessage>(MessageType.ERROR);
        expect(err.message).toMatch(message);
        await b.settle();
        expect(b.count(MessageType.UPDATE_BODY)).toBe(0);
      });

      describe('mass properties', () => {
        const body = (id: string) => (server.getRoomManager().getRoom('room')!.physicsWorld as unknown as { ctx: { bodyMap: Map<string, RAPIER.RigidBody> } }).ctx.bodyMap.get(id)!;
        const r = (n: number) => Math.round(n * 1000) / 1000;
        const read = (id: string) => ({ mass: r(body(id).mass()), comX: r(body(id).localCom().x), inertia: [body(id).principalInertia().x, body(id).principalInertia().y, body(id).principalInertia().z].map(r) });
        /** A 1 m cube, 1000 kg at the default density; its inertia is m/6 about each axis. */
        const cube = (id: string, extra: Partial<BodyDescriptor> = {}) => box(id, { motionType: 'dynamic', ...extra });

        it('replace the ones before; a field left out comes from the shape and its density', async () => {
          const { a, b } = await twoInRoom('room', [], );
          a.send({ type: MessageType.ADD_BODY, body: cube('c', { mass: 6, shape: { ...box('x').shape, density: 500 } }) });
          await b.waitFor(MessageType.ADD_BODY);
          expect(read('c')).toEqual({ mass: 6, comX: 0, inertia: [1, 1, 1] });

          a.send({ type: MessageType.UPDATE_BODY, bodyId: 'c', updates: { massProperties: { mass: 12, centerOfMass: { x: 0.25, y: 0, z: 0 }, inertia: { x: 1, y: 2, z: 3 } } } });
          await b.waitFor(MessageType.UPDATE_BODY);
          expect(read('c')).toEqual({ mass: 12, comX: 0.25, inertia: [12, 24, 36] });

          // Nothing given: the shape at the density it was added with (500 kg/m³), not the mass it was added with.
          a.send({ type: MessageType.UPDATE_BODY, bodyId: 'c', updates: { massProperties: {} } });
          await b.waitFor(MessageType.UPDATE_BODY, (m: ServerMessage) => Object.keys((m as Updated).updates.massProperties as object).length === 0);
          expect(read('c')).toEqual({ mass: 500, comX: 0, inertia: [83.333, 83.333, 83.333] });

          const late = await client();
          late.send({ type: MessageType.JOIN_ROOM, roomId: 'room' });
          const joined = await late.waitFor<{ bodies?: BodyDescriptor[] } & ServerMessage>(MessageType.ROOM_JOINED);
          expect(joined.bodies![0]).not.toHaveProperty('mass');
          expect(joined.bodies![0]).not.toHaveProperty('centerOfMass');
        });

        it('are stored for late joiners, and do nothing to a body that is not dynamic', async () => {
          const { a, b } = await twoInRoom();
          a.send({ type: MessageType.ADD_BODY, body: box('fixed') });
          a.send({ type: MessageType.ADD_BODY, body: cube('c') });
          await b.waitFor(MessageType.ADD_BODY, (m: ServerMessage) => (m as { body: BodyDescriptor }).body.id === 'c');
          a.send({ type: MessageType.UPDATE_BODY, bodyId: 'fixed', updates: { massProperties: { mass: 5 } } });
          a.send({ type: MessageType.UPDATE_BODY, bodyId: 'c', updates: { massProperties: { mass: 5 } } });
          await b.waitFor(MessageType.UPDATE_BODY, (m: ServerMessage) => (m as Updated).bodyId === 'c');
          expect(read('fixed').mass).toBe(1000); // untouched: Rapier still reports the shape's mass for a fixed body
          expect(read('c').mass).toBe(5);
          const late = await client();
          late.send({ type: MessageType.JOIN_ROOM, roomId: 'room' });
          const joined = await late.waitFor<{ bodies?: BodyDescriptor[] } & ServerMessage>(MessageType.ROOM_JOINED);
          expect(joined.bodies!.find((d) => d.id === 'c')).toEqual(cube('c', { mass: 5 }));
        });

        it.each([
          ['a negative mass', { mass: -1 }, /massProperties.mass must be a number, 0 or more/],
          ['a centre of mass missing z', { centerOfMass: { x: 0, y: 0 } }, /massProperties.centerOfMass must have numbers for x, y, z/],
          ['an inertia that is not a vector', { inertia: 4 }, /massProperties.inertia/],
          ['an orientation without w', { inertiaOrientation: { x: 0, y: 0, z: 0 } }, /massProperties.inertiaOrientation must have numbers for x, y, z, w/],
        ])('%s is refused with an error to the sender', async (_label, massProperties, message) => {
          const { a, b } = await twoInRoom();
          a.send({ type: MessageType.ADD_BODY, body: cube('c') });
          await b.waitFor(MessageType.ADD_BODY);
          a.send({ type: MessageType.UPDATE_BODY, bodyId: 'c', updates: { massProperties } } as unknown as ClientMessage);
          const err = await a.waitFor<{ message: string } & ServerMessage>(MessageType.ERROR);
          expect(err.message).toMatch(message);
          expect(read('c').mass).toBe(1000);
        });
      });

      it('an update for a body the room does not have is ignored: no error, nothing passed on', async () => {
        const { a, b } = await twoInRoom();
        a.send({ type: MessageType.UPDATE_BODY, bodyId: 'gone', updates: { isTrigger: true } });
        await a.settle(100);
        expect(a.received.filter((m) => m.type === MessageType.ERROR)).toEqual([]);
        expect(b.count(MessageType.UPDATE_BODY)).toBe(0);
      });

      it('unknown fields are dropped before the update is stored or passed on', async () => {
        const { a, b } = await twoInRoom();
        a.send({ type: MessageType.ADD_BODY, body: box('b1') });
        await b.waitFor(MessageType.ADD_BODY);
        a.send({ type: MessageType.UPDATE_BODY, bodyId: 'b1', updates: { isTrigger: true, id: 'other', motionType: 'dynamic' } } as unknown as ClientMessage);
        const atB = await b.waitFor<Updated>(MessageType.UPDATE_BODY);
        expect(atB.updates).toEqual({ isTrigger: true });
        const late = await client();
        late.send({ type: MessageType.JOIN_ROOM, roomId: 'room' });
        const joined = await late.waitFor<{ bodies?: BodyDescriptor[] } & ServerMessage>(MessageType.ROOM_JOINED);
        expect(joined.bodies).toEqual([{ ...box('b1'), isTrigger: true }]);
      });
    });

    it('adding a body id twice is a no-op', async () => {
      const { a } = await twoInRoom();
      a.send({ type: MessageType.ADD_BODY, body: box('b1') });
      a.send({ type: MessageType.ADD_BODY, body: box('b1') });
      await a.waitFor(MessageType.ADD_BODY);
      await a.settle();
      expect(a.count(MessageType.ADD_BODY)).toBe(1);
    });
  });

  describe('constraints', () => {
    const lock: ConstraintDescriptor = {
      id: 'c1', type: 'lock', bodyIdA: 'a1', bodyIdB: 'a2',
      pivotA: { x: 0.5, y: 0, z: 0 }, pivotB: { x: -0.5, y: 0, z: 0 },
    };

    it('add, update and remove are broadcast in order', async () => {
      const { a, b } = await twoInRoom('room', [box('a1', { motionType: 'dynamic' }), box('a2', { motionType: 'dynamic', position: { x: 1, y: 0, z: 0 } })]);
      a.send({ type: MessageType.ADD_CONSTRAINT, constraint: lock });
      await b.waitFor(MessageType.ADD_CONSTRAINT);
      a.send({ type: MessageType.UPDATE_CONSTRAINT, constraintId: 'c1', updates: { enabled: false } });
      await b.waitFor(MessageType.UPDATE_CONSTRAINT);
      a.send({ type: MessageType.REMOVE_CONSTRAINT, constraintId: 'c1' });
      await b.waitFor(MessageType.REMOVE_CONSTRAINT);

      const order = b.received
        .map((m) => m.type)
        .filter((t) => t === MessageType.ADD_CONSTRAINT || t === MessageType.UPDATE_CONSTRAINT || t === MessageType.REMOVE_CONSTRAINT);
      expect(order).toEqual([MessageType.ADD_CONSTRAINT, MessageType.UPDATE_CONSTRAINT, MessageType.REMOVE_CONSTRAINT]);
    });

    it('a constraint on a missing body returns an error to the sender only', async () => {
      const { a, b } = await twoInRoom();
      a.send({ type: MessageType.ADD_CONSTRAINT, constraint: { ...lock, bodyIdA: 'missing' } });
      const err = await a.waitFor(MessageType.ERROR);
      expect((err as { message: string }).message).toContain('not found');
      await b.settle();
      expect(b.count(MessageType.ERROR)).toBe(0);
      expect(b.count(MessageType.ADD_CONSTRAINT)).toBe(0);
    });
  });

  describe('simulation and input', () => {
    it('START_SIMULATION notifies everyone and state updates follow', async () => {
      const { a, b } = await twoInRoom('room', [box('falling', { motionType: 'dynamic', position: { x: 0, y: 5, z: 0 } })]);
      a.send({ type: MessageType.START_SIMULATION });
      await a.waitFor(MessageType.SIMULATION_STARTED);
      await b.waitFor(MessageType.SIMULATION_STARTED);
      await b.waitFor(MessageType.ROOM_STATE);
      expect(server.getRoomManager().getRoom('room')!.isSimulationRunning).toBe(true);
    });

    it('CLIENT_INPUT is applied on the server', async () => {
      const { a } = await twoInRoom('room', [box('kick', { motionType: 'dynamic', position: { x: 0, y: 5, z: 0 } })]);
      a.send({ type: MessageType.START_SIMULATION });
      await a.waitFor(MessageType.SIMULATION_STARTED);
      const room = server.getRoomManager().getRoom('room')!;
      a.send({
        type: MessageType.CLIENT_INPUT,
        input: {
          tick: room.tickNumber,
          sequenceNum: 0,
          actions: [{ type: 'setVelocity', bodyId: 'kick', data: { linVel: { x: 7, y: 0, z: 0 } } }],
        },
      } as ClientMessage);

      // The input lands on a later tick; wait for a state update showing it.
      const state = await a.waitFor(MessageType.ROOM_STATE, (m) =>
        (m as { bodies: Array<{ linVel: { x: number } }> }).bodies.some((bd) => bd.linVel.x > 6), 3000);
      expect(state).toBeTruthy();
    });

    it('BODY_EVENT from a joined client is accepted without a reply', async () => {
      const { a } = await twoInRoom();
      a.send({ type: MessageType.BODY_EVENT, bodyId: 'x', eventType: 'clicked' } as ClientMessage);
      await a.settle();
      expect(a.count(MessageType.ERROR)).toBe(0);
    });
  });

  describe('queries', () => {
    const rot = { x: 0, y: 0, z: 0, w: 1 };
    const sphere = { type: 'sphere' as const, params: { radius: 0.25 } };

    /** Queries see bodies only after a physics step, so start the simulation first. */
    async function roomWithTarget() {
      const r = await twoInRoom('room', [box('target', { position: { x: 3, y: 0, z: 0 } })]);
      r.a.send({ type: MessageType.START_SIMULATION });
      await r.a.waitFor(MessageType.ROOM_STATE);
      return r;
    }

    it('SHAPE_CAST_REQUEST returns a hit to the sender only', async () => {
      const { a, b } = await roomWithTarget();
      a.send({ type: MessageType.SHAPE_CAST_REQUEST, request: { queryId: 1, shape: sphere, startPosition: { x: 0, y: 0, z: 0 }, endPosition: { x: 6, y: 0, z: 0 }, rotation: rot } });
      const res = await a.waitFor(MessageType.SHAPE_CAST_RESPONSE);
      expect((res as { response: object }).response).toMatchObject({ queryId: 1, hit: true, hitBodyId: 'target' });
      await b.settle();
      expect(b.count(MessageType.SHAPE_CAST_RESPONSE)).toBe(0);
    });

    it('POINT_PROXIMITY_REQUEST finds the nearest body within range', async () => {
      const { a } = await roomWithTarget();
      a.send({ type: MessageType.POINT_PROXIMITY_REQUEST, request: { queryId: 2, position: { x: 1.5, y: 0, z: 0 }, maxDistance: 2 } });
      const res = await a.waitFor(MessageType.POINT_PROXIMITY_RESPONSE);
      expect((res as { response: { distance: number } }).response).toMatchObject({ queryId: 2, hit: true, hitBodyId: 'target' });
      expect((res as { response: { distance: number } }).response.distance).toBeCloseTo(1, 3);
    });

    it('SHAPE_PROXIMITY_REQUEST finds the nearby body', async () => {
      const { a } = await roomWithTarget();
      // Target box face at x = 2.5; sphere (r = 0.25) at x = 2 leaves a 0.25 gap.
      a.send({ type: MessageType.SHAPE_PROXIMITY_REQUEST, request: { queryId: 3, shape: sphere, position: { x: 2, y: 0, z: 0 }, rotation: rot, maxDistance: 1 } });
      const res = await a.waitFor(MessageType.SHAPE_PROXIMITY_RESPONSE);
      const response = (res as { response: { queryId: number; hit: boolean; hitBodyId?: string; distance?: number } }).response;
      expect(response).toMatchObject({ queryId: 3, hit: true, hitBodyId: 'target' });
      expect(response.distance).toBeCloseTo(0.25, 3);
    });
  });

  describe('queries before the simulation starts (iss-a0fgv04)', () => {
    it('a point query before START_SIMULATION answers normally and does not break the room', async () => {
      // Initial bodies load when the simulation starts; ADD_BODY puts one in the world now.
      const { a, b } = await twoInRoom('room', [box('falling', { motionType: 'dynamic', position: { x: -3, y: 5, z: 0 } })]);
      a.send({ type: MessageType.ADD_BODY, body: box('target', { position: { x: 3, y: 0, z: 0 } }) });
      await a.waitFor(MessageType.ADD_BODY);

      a.send({ type: MessageType.POINT_PROXIMITY_REQUEST, request: { queryId: 9, position: { x: 1.5, y: 0, z: 0 }, maxDistance: 2 } });
      const res = await a.waitFor(MessageType.POINT_PROXIMITY_RESPONSE);
      expect((res as { response: object }).response).toMatchObject({ queryId: 9, hit: true, hitBodyId: 'target' });
      expect(a.count(MessageType.ERROR)).toBe(0);

      // The room must still simulate: the dynamic body falls and both clients get state.
      a.send({ type: MessageType.START_SIMULATION });
      await b.waitFor(MessageType.SIMULATION_STARTED);
      const moved = await b.waitFor(MessageType.ROOM_STATE, (m) =>
        (m as { bodies: Array<{ linVel: { y: number } }> }).bodies.some((bd) => bd.linVel.y < -0.5), 3000);
      expect(moved).toBeTruthy();
      expect(server.getRoomManager().getRoom('room')!.isSimulationRunning).toBe(true);
    });
  });

  describe('binary relay', () => {
    it('relays mesh binaries to the other clients and replays them to late joiners', async () => {
      const { a, b } = await twoInRoom();
      a.send({ type: MessageType.ADD_BODY, body: box('m1') });
      await b.waitFor(MessageType.ADD_BODY);
      const mesh = encodeMeshBinary('m1', new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), undefined, undefined, undefined, new Uint32Array([0, 1, 2]));
      a.sendRaw(mesh);
      await b.settle(100);
      expect(b.raw.some((r) => r.length === mesh.length && r[0] === mesh[0])).toBe(true);

      const late = await client();
      late.send({ type: MessageType.JOIN_ROOM, roomId: 'room' });
      await late.waitFor(MessageType.ROOM_JOINED);
      await late.settle(100);
      expect(late.raw.some((r) => r.length === mesh.length && r[0] === mesh[0])).toBe(true);
    });

    // --- every kind of asset message ---
    const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
    /** The asset messages (opcodes 0x03–0x08) a client has received, in order. */
    const assetsAt = (c: TestClient) => c.raw.filter((r) => r[0] >= 0x03 && r[0] <= 0x08).map(hex);
    const tri = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const idx = new Uint32Array([0, 1, 2]);
    const rgb = { r: 1, g: 0.5, b: 0.25 };
    const texture = (hash: string, byte = 7) => encodeTextureDef(hash, new Uint8Array([byte, byte, byte]));
    const material = (hash: string, alpha = 1) => encodeMaterialDef({ hash, diffuseColor: rgb, specularColor: rgb, emissiveColor: rgb, ambientColor: rgb, alpha, specularPower: 64 });
    const pbr = (hash: string) => encodePBRMaterialDef({
      hash, albedoColor: rgb, reflectivityColor: rgb, emissiveColor: rgb, ambientColor: rgb, alpha: 1, metallic: null, roughness: null,
      microSurface: 1, indexOfRefraction: 1.5, directIntensity: 1, environmentIntensity: 1, specularIntensity: 1,
    });
    const geometry = (hash: string, x = 0) => encodeGeometryDef(hash, new Float32Array([x, 0, 0, 1, 0, 0, 0, 1, 0]), undefined, undefined, undefined, idx);
    const wholeMesh = (bodyId: string, x = 0) => encodeMeshBinary(bodyId, new Float32Array([x, 0, 0, 1, 0, 0, 0, 1, 0]), undefined, undefined, undefined, idx);
    async function lateJoiner(): Promise<string[]> {
      const late = await client();
      late.send({ type: MessageType.JOIN_ROOM, roomId: 'room' });
      await late.waitFor(MessageType.ROOM_JOINED);
      await late.settle(100);
      return assetsAt(late);
    }

    it('relays each kind of asset, byte for byte, to everyone but its sender', async () => {
      const { a, b } = await twoInRoom();
      const sent = [texture('tex-1'), material('mat-1'), pbr('pbr-1'), geometry('geo-1'), encodeMeshRef('b1', 'geo-1', 'mat-1'), wholeMesh('m1')];
      for (const bytes of sent) a.sendRaw(bytes);
      await b.settle(150);
      expect(assetsAt(b)).toEqual(sent.map(hex));
      expect(assetsAt(a)).toEqual([]);
    });

    it('a late joiner gets them in an order it can use: whole meshes, textures, materials, geometry, then mesh references', async () => {
      const { a, b } = await twoInRoom();
      // Sent back to front, to show the order comes from the server and not from arrival.
      const ref = encodeMeshRef('b1', 'geo-1', 'mat-1');
      const sent = [ref, geometry('geo-1'), pbr('pbr-1'), material('mat-1'), texture('tex-1'), wholeMesh('m1')];
      for (const bytes of sent) a.sendRaw(bytes);
      await b.settle(150);
      expect(await lateJoiner()).toEqual([wholeMesh('m1'), texture('tex-1'), pbr('pbr-1'), material('mat-1'), geometry('geo-1'), ref].map(hex));
    });

    it('keeps a definition once per hash (the first one sent) and the latest message per body', async () => {
      const { a, b } = await twoInRoom();
      for (const bytes of [
        texture('tex-1', 7), material('mat-1', 1), geometry('geo-1', 0), encodeMeshRef('b1', 'geo-1', 'mat-1'), wholeMesh('m1', 0),
        // The same hashes and bodies again, with different contents, from the other client.
        texture('tex-1', 9), material('mat-1', 0.5), geometry('geo-1', 5),
      ]) a.sendRaw(bytes);
      await b.settle(100);
      for (const bytes of [encodeMeshRef('b1', 'geo-2', 'mat-2'), wholeMesh('m1', 5)]) b.sendRaw(bytes);
      await a.settle(150);
      // Repeats are still relayed: only the store keeps the first.
      expect(assetsAt(b)).toHaveLength(8);
      expect(assetsAt(a)).toEqual([encodeMeshRef('b1', 'geo-2', 'mat-2'), wholeMesh('m1', 5)].map(hex));
      expect(await lateJoiner()).toEqual([
        wholeMesh('m1', 5), texture('tex-1', 7), material('mat-1', 1), geometry('geo-1', 0), encodeMeshRef('b1', 'geo-2', 'mat-2'),
      ].map(hex));
    });

    it("removing a body drops its mesh reference and whole mesh, and keeps the definitions for reuse", async () => {
      const { a, b } = await twoInRoom();
      for (const id of ['b1', 'b2']) a.send({ type: MessageType.ADD_BODY, body: box(id) });
      await b.waitFor(MessageType.ADD_BODY, (m: ServerMessage) => (m as { body: BodyDescriptor }).body.id === 'b2');
      for (const bytes of [
        texture('tex-1'), material('mat-1'), geometry('geo-1'),
        encodeMeshRef('b1', 'geo-1', 'mat-1'), encodeMeshRef('b2', 'geo-1', 'mat-1'), wholeMesh('b1'), wholeMesh('b2'),
      ]) a.sendRaw(bytes);
      await b.settle(100);
      a.send({ type: MessageType.REMOVE_BODY, bodyId: 'b1' });
      await b.waitFor(MessageType.REMOVE_BODY);
      expect(await lateJoiner()).toEqual([
        wholeMesh('b2'), texture('tex-1'), material('mat-1'), geometry('geo-1'), encodeMeshRef('b2', 'geo-1', 'mat-1'),
      ].map(hex));
    });

    it('restarting the simulation forgets every stored asset', async () => {
      const { a, b } = await twoInRoom();
      for (const bytes of [texture('tex-1'), material('mat-1'), pbr('pbr-1'), geometry('geo-1'), encodeMeshRef('b1', 'geo-1', 'mat-1'), wholeMesh('m1')]) a.sendRaw(bytes);
      await b.settle(100);
      expect(await lateJoiner()).toHaveLength(6);
      a.send({ type: MessageType.START_SIMULATION });
      await b.waitFor(MessageType.SIMULATION_STARTED);
      expect(await lateJoiner()).toEqual([]);
    });

    it('ignores every kind of asset from a client that is not in a room', async () => {
      const { b } = await twoInRoom();
      const outsider = await client();
      for (const bytes of [texture('tex-1'), material('mat-1'), pbr('pbr-1'), geometry('geo-1'), encodeMeshRef('b1', 'geo-1', 'mat-1'), wholeMesh('m1')]) outsider.sendRaw(bytes);
      await outsider.settle(150);
      expect(outsider.raw).toEqual([]);
      expect(assetsAt(b)).toEqual([]);
      expect(await lateJoiner()).toEqual([]);
    });

    it('ignores binary messages from a client that is not in a room', async () => {
      const c = await client();
      c.sendRaw(encodeMeshBinary('x', new Float32Array(9), undefined, undefined, undefined, new Uint32Array([0, 1, 2])));
      await c.settle();
      expect(c.raw).toEqual([]);
    });
  });

  describe('malformed input', () => {
    it('answers garbage bytes with an error and keeps the connection usable', async () => {
      const c = await client();
      c.sendRaw(new Uint8Array([0x02, 0xc1, 0xff]));
      const err = await c.waitFor(MessageType.ERROR);
      expect((err as { message: string }).message).toBe('Invalid message format');

      c.send({ type: MessageType.CREATE_ROOM, roomId: 'still-works', initialBodies: [] });
      await c.waitFor(MessageType.ROOM_CREATED);
    });
  });
});

describe('PhysicsServer.start', () => {
  beforeAll(async () => {
    await RAPIER.init();
  });

  it('reports the OS-assigned port when started on port 0', async () => {
    const server = new PhysicsServer(RAPIER, { logger: silentLogger });
    expect(server.port).toBeNull();
    await server.start(0);
    expect(server.port).toBeGreaterThan(0);
    server.stop();
    expect(server.port).toBeNull();
  });

  it('rejects instead of hanging when the port is already in use', async () => {
    const first = new PhysicsServer(RAPIER, { logger: silentLogger });
    await first.start(0);
    const second = new PhysicsServer(RAPIER, { logger: silentLogger });
    await expect(second.start(first.port!)).rejects.toThrow(/EADDRINUSE/);
    first.stop();
  });
});

describe('ClientConnection.send', () => {
  it('drops messages when the socket is not open', () => {
    const sent: Uint8Array[] = [];
    const fakeWs = { readyState: 3, OPEN: 1, send: (d: Uint8Array) => sent.push(d) } as unknown as WebSocket;
    const conn = new ClientConnection('c1', fakeWs);
    conn.send(new Uint8Array([1]));
    expect(sent).toEqual([]);
  });

  it('sends when the socket is open', () => {
    const sent: Uint8Array[] = [];
    const fakeWs = { readyState: 1, OPEN: 1, send: (d: Uint8Array) => sent.push(d) } as unknown as WebSocket;
    new ClientConnection('c1', fakeWs).send(new Uint8Array([1]));
    expect(sent).toHaveLength(1);
  });
});
