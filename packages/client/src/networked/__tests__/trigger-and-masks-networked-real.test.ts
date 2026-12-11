/**
 * Triggers and collision filter masks through the real networked path: two
 * NetworkedRapierPlugins talking to a real PhysicsServer over WebSockets. The
 * server is authoritative, so each check reads the server's colliders and its
 * simulation; the second client shows what other clients are told.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  NullEngine, Scene, Vector3, Quaternion, TransformNode, PhysicsBody, PhysicsMotionType, PhysicsShapeBox, PhysicsShapeSphere, PhysicsRaycastResult,
} from '@babylonjs/core';
import type { PhysicsShape } from '@babylonjs/core';
import type { PhysicsEngine } from '@babylonjs/core/Physics/v2/physicsEngine';
import { PhysicsServer, silentLogger } from '@rapierphysicsplugin/server';
import { NetworkedRapierPlugin } from '../plugin.js';

let server: PhysicsServer;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const room = () => server.getRoomManager().getRoom('demo')!;
const onServer = (id: string) => room().physicsWorld.getBodyState(id)!;
/** The server's collider for a body: whether it is a sensor, and its groups as [membership, collide]. */
function serverCollider(id: string) {
  const ctx = (room().physicsWorld as unknown as { ctx: { colliderMap: Map<string, RAPIER.Collider[]> } }).ctx;
  const collider = ctx.colliderMap.get(id)![0];
  const groups = collider.collisionGroups();
  return { sensor: collider.isSensor(), membership: groups >>> 16, collide: groups & 0xFFFF };
}

interface Client { engine: NullEngine; scene: Scene; plugin: NetworkedRapierPlugin }
const clients: Client[] = [];
async function join(): Promise<Client> {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const { plugin } = await NetworkedRapierPlugin.createAsync(
    RAPIER, new Vector3(0, -9.81, 0), { serverUrl: `ws://localhost:${server.port}`, roomId: 'demo' }, scene,
  );
  const c = { engine, scene, plugin };
  clients.push(c);
  return c;
}
let a: Client;
let b: Client;

beforeAll(async () => {
  await RAPIER.init();
  server = new PhysicsServer(RAPIER, { logger: silentLogger });
  await server.start(0);
  server.getRoomManager().createRoom('demo', [], { x: 0, y: -9.81, z: 0 });
  a = await join();
  b = await join();
  if (!a.plugin.simulationRunning) a.plugin.startSimulation();
  await sleep(200);
});
afterAll(() => {
  for (const c of clients) { c.scene.dispose(); c.engine.dispose(); }
  server.stop();
});

/** A body made on client A. Each test works in its own column of x so they don't meet. */
function make(name: string, x: number, y: number, type: PhysicsMotionType, shape: PhysicsShape): PhysicsBody {
  const node = new TransformNode(name, a.scene);
  node.position.set(x, y, 0);
  node.rotationQuaternion = Quaternion.Identity();
  const body = new PhysicsBody(node, type, false, a.scene);
  body.shape = shape;
  if (type === PhysicsMotionType.DYNAMIC) body.setMassProperties({ mass: 1 });
  return body;
}
const floorShape = () => new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(4, 1, 4), a.scene);
const ballShape = () => new PhysicsShapeSphere(Vector3.Zero(), 0.5, a.scene);
/** The shape client B built for a body that client A made. */
const atB = (id: string) => (b.plugin as unknown as { idToBody: Map<string, PhysicsBody> }).idToBody.get(id)!.shape!;
const BIT1 = 1 << 1, BIT2 = 1 << 2, BIT3 = 1 << 3;

describe('collision filter masks reach the server', () => {
  it('masks set when the body is made go in its descriptor: the server and other clients have them', async () => {
    const floor = floorShape();
    floor.filterMembershipMask = BIT1;
    floor.filterCollideMask = BIT2;
    make('f1', 0, -0.5, PhysicsMotionType.STATIC, floor);
    const passes = ballShape(); // in group 3, which the floor does not collide with
    passes.filterMembershipMask = BIT3;
    make('passes', -1, 1, PhysicsMotionType.DYNAMIC, passes);
    const rests = ballShape(); // in group 2, and collides with group 1
    rests.filterMembershipMask = BIT2;
    rests.filterCollideMask = BIT1;
    make('rests', 1, 1, PhysicsMotionType.DYNAMIC, rests);
    const plain = ballShape();
    make('plain', 0, 6, PhysicsMotionType.STATIC, plain); // no masks: every group, and nothing sent for it

    await sleep(1500);
    expect(serverCollider('f1')).toEqual({ sensor: false, membership: BIT1, collide: BIT2 });
    expect(serverCollider('passes')).toEqual({ sensor: false, membership: BIT3, collide: 0xFFFF });
    expect(serverCollider('plain')).toEqual({ sensor: false, membership: 0xFFFF, collide: 0xFFFF });
    expect(onServer('rests').position.y).toBeCloseTo(0.5, 1);
    expect(onServer('passes').position.y).toBeLessThan(-2); // fell through (was: rested, masks never left the client)

    expect(atB('f1').filterMembershipMask).toBe(BIT1);
    expect(atB('f1').filterCollideMask).toBe(BIT2);
    expect(atB('rests').filterCollideMask).toBe(BIT1);
  });

  it('a mask changed later is sent as an update, keeps the other mask, and reaches other clients without coming back', async () => {
    const floor = floorShape();
    make('f2', 20, -0.5, PhysicsMotionType.STATIC, floor);
    const ball = ballShape();
    make('ball2', 20, 1, PhysicsMotionType.DYNAMIC, ball);
    await sleep(1000);
    expect(onServer('ball2').position.y).toBeCloseTo(0.5, 1); // resting, and by now asleep

    const updates = vi.spyOn(room(), 'updateBody');
    floor.filterMembershipMask = BIT1;
    await sleep(300);
    expect(serverCollider('f2')).toEqual({ sensor: false, membership: BIT1, collide: 0xFFFF });
    expect(onServer('ball2').position.y).toBeCloseTo(0.5, 1); // the ball collides with every group: still resting

    ball.filterCollideMask = BIT2; // no longer collides with the floor's group
    await sleep(1000);
    expect(serverCollider('ball2')).toEqual({ sensor: false, membership: 0xFFFF, collide: BIT2 });
    expect(onServer('ball2').position.y).toBeLessThan(-1); // woke up and fell through

    expect(atB('f2').filterMembershipMask).toBe(BIT1);
    expect(atB('ball2').filterCollideMask).toBe(BIT2);
    // Two changes on A, two updates at the server: B applied them without sending them back.
    expect(updates.mock.calls.map((c) => [c[0], c[1]])).toEqual([['f2', { filterMembershipMask: BIT1 }], ['ball2', { filterCollideMask: BIT2 }]]);
    updates.mockRestore();
  });

  it('a mask changed from another client, on a body it did not make, reaches the server and the body\'s maker', async () => {
    const floor = floorShape();
    make('f3', 40, -0.5, PhysicsMotionType.STATIC, floor);
    await sleep(400);
    atB('f3').filterCollideMask = BIT3;
    await sleep(300);
    expect(serverCollider('f3').collide).toBe(BIT3);
    expect(floor.filterCollideMask).toBe(BIT3);
  });
});

describe('a trigger changed after the body was sent reaches the server', () => {
  it('a floor turned into a trigger lets the ball resting on it fall; turned back, it is solid again', async () => {
    const floor = floorShape();
    make('f4', 60, -0.5, PhysicsMotionType.STATIC, floor);
    make('ball4', 60, 1, PhysicsMotionType.DYNAMIC, ballShape());
    await sleep(1000);
    expect(serverCollider('f4').sensor).toBe(false);
    expect(onServer('ball4').position.y).toBeCloseTo(0.5, 1);

    floor.isTrigger = true;
    await sleep(1000);
    expect(serverCollider('f4').sensor).toBe(true);
    expect(onServer('ball4').position.y).toBeLessThan(-1); // was 0.5: the server's floor stayed solid
    expect(atB('f4').isTrigger).toBe(true);

    floor.isTrigger = false;
    await sleep(300);
    expect(serverCollider('f4').sensor).toBe(false);
    expect(atB('f4').isTrigger).toBe(false);
    make('second4', 60, 1, PhysicsMotionType.DYNAMIC, ballShape());
    await sleep(1000);
    expect(onServer('second4').position.y).toBeCloseTo(0.5, 1);
  });

  it('a trigger set as the body is made still goes in the descriptor, with no update', async () => {
    const updates = vi.spyOn(room(), 'updateBody');
    const zone = floorShape();
    make('zone5', 80, 0, PhysicsMotionType.STATIC, zone);
    zone.isTrigger = true; // same tick as the body: before it is sent
    zone.filterCollideMask = BIT2;
    await sleep(400);
    expect(serverCollider('zone5')).toEqual({ sensor: true, membership: 0xFFFF, collide: BIT2 });
    expect(atB('zone5').isTrigger).toBe(true);
    expect(updates).not.toHaveBeenCalled();
    updates.mockRestore();
  });
});

describe('a client that joins later', () => {
  it('gets each body as it is now, and its own raycasts follow the masks', async () => {
    const wall = floorShape();
    make('wall6', 100, 0, PhysicsMotionType.STATIC, wall);
    await sleep(400);
    wall.filterMembershipMask = BIT2; // after it was sent
    wall.isTrigger = true;
    await sleep(300);

    const late = await join();
    await sleep(400);
    const shape = (late.plugin as unknown as { idToBody: Map<string, PhysicsBody> }).idToBody.get('wall6')!.shape!;
    expect(shape.filterMembershipMask).toBe(BIT2);
    expect(shape.isTrigger).toBe(true);
    expect(atLate(late, 'f1').filterCollideMask).toBe(BIT2); // from the first test's descriptor

    const physics = late.scene.getPhysicsEngine() as PhysicsEngine;
    const cast = (collideWith: number) => {
      const r = new PhysicsRaycastResult();
      physics.raycastToRef(new Vector3(100, 10, 0), new Vector3(100, -10, 0), r, { collideWith });
      return r.hasHit;
    };
    expect(cast(BIT2)).toBe(true);
    expect(cast(BIT3)).toBe(false);
  });
});
const atLate = (c: Client, id: string) => (c.plugin as unknown as { idToBody: Map<string, PhysicsBody> }).idToBody.get(id)!.shape!;
