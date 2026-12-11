import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  MessageType,
  encodeMessage,
  encodeMeshBinary,
  encodeGeometryDef,
  encodeMeshRef,
  encodeMaterialDef,
  encodePBRMaterialDef,
  encodeTextureDef,
  FIELD_POSITION,
} from '@rapierphysicsplugin/shared';
import type {
  BodyDescriptor,
  BodyState,
  ClientMessage,
  ConstraintDescriptor,
  RoomSnapshot,
  ServerMessage,
} from '@rapierphysicsplugin/shared';
import { dispatchBinaryMessage, type MessageHandlerContext, type SyncClientMutableState } from '../sync-message-handler.js';
import { BodyStateTracker } from '../sync-body-state.js';
import { ClockSyncClient } from '../clock-sync.js';
import { StateReconciler } from '../state-reconciler.js';
import { Interpolator } from '../interpolator.js';
import { InputManager } from '../input-manager.js';
import { SyncCallbacks } from '../sync-callbacks.js';
import { QueryManager } from '../sync-queries.js';

// --- Fixtures ---

function bodyState(id: string, x = 0): BodyState {
  return {
    id,
    position: { x, y: 1, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    linVel: { x: 0, y: 0, z: 0 },
    angVel: { x: 0, y: 0, z: 0 },
  };
}

function descriptor(id: string): BodyDescriptor {
  return {
    id,
    shape: { type: 'box', params: { halfExtents: { x: 0.5, y: 0.5, z: 0.5 } } },
    motionType: 'dynamic',
    position: { x: 0, y: 1, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
  };
}

function constraint(id: string): ConstraintDescriptor {
  return { id, type: 'lock', bodyIdA: 'a', bodyIdB: 'b', pivotA: { x: 0, y: 0, z: 0 }, pivotB: { x: 0, y: 0, z: 0 } } as ConstraintDescriptor;
}

function snapshot(tick: number, bodies: BodyState[]): RoomSnapshot {
  return { tick, timestamp: 1000 + tick, bodies };
}

/** A handler context built from the real client components, as SyncClient builds it. */
function makeContext() {
  const sent: ClientMessage[] = [];
  const state: SyncClientMutableState = {
    simulationRunning: false,
    roomId: null,
    clientId: null,
    createResolve: null,
    createReject: null,
    joinResolve: null,
    joinReject: null,
  };
  const ctx: MessageHandlerContext = {
    state,
    bodyState: new BodyStateTracker(),
    clockSync: new ClockSyncClient(),
    reconciler: new StateReconciler(new Interpolator(0)),
    inputManager: new InputManager(),
    callbacks: new SyncCallbacks(),
    queries: new QueryManager(() => true, (msg) => sent.push(msg)),
    send: (msg) => sent.push(msg),
  };
  return { ctx, state, sent };
}

/** Encode a server message exactly as the server does, then dispatch it. */
function deliver(ctx: MessageHandlerContext, message: ServerMessage, idToIndex?: Map<string, number>): void {
  dispatchBinaryMessage(encodeMessage(message, idToIndex), ctx);
}

describe('dispatchBinaryMessage', () => {
  let ctx: MessageHandlerContext;
  let state: SyncClientMutableState;
  let sent: ClientMessage[];

  beforeEach(() => {
    ({ ctx, state, sent } = makeContext());
  });

  afterEach(() => {
    ctx.inputManager.stop();
    ctx.queries.cleanup();
    vi.restoreAllMocks();
  });

  describe('room lifecycle', () => {
    it('ROOM_CREATED resolves the pending create once', () => {
      const resolve = vi.fn();
      state.createResolve = resolve;
      deliver(ctx, { type: MessageType.ROOM_CREATED, roomId: 'r1' });
      expect(resolve).toHaveBeenCalledOnce();
      expect(state.createResolve).toBeNull();
    });

    it('ROOM_JOINED records the room, loads state, starts input and resolves the join', () => {
      const joinResolve = vi.fn();
      state.joinResolve = joinResolve;
      const added: BodyDescriptor[] = [];
      const constraints: ConstraintDescriptor[] = [];
      ctx.callbacks.onBodyAdded((b) => added.push(b));
      ctx.callbacks.onConstraintAdded((c) => constraints.push(c));
      const startSpy = vi.spyOn(ctx.inputManager, 'start');

      const snap = snapshot(5, [bodyState('box1', 1), bodyState('box2', 2)]);
      deliver(ctx, {
        type: MessageType.ROOM_JOINED,
        roomId: 'r1',
        clientId: 'client_7',
        simulationRunning: true,
        snapshot: snap,
        bodyIdMap: { box1: 0, box2: 1 },
        bodies: [descriptor('box1'), descriptor('box2')],
        constraints: [constraint('c1')],
      });

      expect(state.roomId).toBe('r1');
      expect(state.clientId).toBe('client_7');
      expect(state.simulationRunning).toBe(true);
      expect(ctx.bodyState.idToIndex.get('box2')).toBe(1);
      expect(ctx.bodyState.fullStateMap.get('box1')!.position.x).toBe(1);
      expect(added.map((b) => b.id)).toEqual(['box1', 'box2']);
      expect(constraints.map((c) => c.id)).toEqual(['c1']);
      expect(startSpy).toHaveBeenCalledOnce();
      expect(joinResolve).toHaveBeenCalledWith(expect.objectContaining({ tick: 5 }));
      expect(state.joinResolve).toBeNull();
    });

    it('ROOM_JOINED wires queued input to the reconciler and the server', () => {
      deliver(ctx, {
        type: MessageType.ROOM_JOINED,
        roomId: 'r1',
        clientId: 'c',
        simulationRunning: true,
        snapshot: snapshot(0, []),
      });

      ctx.inputManager.queueAction({ type: 'applyImpulse', bodyId: 'box1', data: { impulse: { x: 1, y: 0, z: 0 } } });
      ctx.inputManager.flush();

      expect(sent).toContainEqual(expect.objectContaining({ type: MessageType.CLIENT_INPUT }));
      expect(ctx.reconciler.getPendingInputs()).toHaveLength(1);
    });

    it('SIMULATION_STARTED resets state, reloads bodies and notifies listeners', () => {
      const clearSpy = vi.spyOn(ctx.reconciler, 'clear');
      const started: RoomSnapshot[] = [];
      const added: string[] = [];
      ctx.callbacks.onSimulationStarted((s) => started.push(s));
      ctx.callbacks.onBodyAdded((b) => added.push(b.id));
      ctx.bodyState.initFullState([bodyState('stale')]);

      deliver(ctx, {
        type: MessageType.SIMULATION_STARTED,
        snapshot: snapshot(0, [bodyState('box1')]),
        bodyIdMap: { box1: 3 },
        bodies: [descriptor('box1')],
        constraints: [constraint('c1')],
      });

      expect(state.simulationRunning).toBe(true);
      expect(clearSpy).toHaveBeenCalledOnce();
      expect(ctx.bodyState.fullStateMap.has('stale')).toBe(false);
      expect(ctx.bodyState.indexToId.get(3)).toBe('box1');
      expect(added).toEqual(['box1']);
      expect(started).toHaveLength(1);
    });
  });

  describe('state updates', () => {
    function join(bodyIdMap: Record<string, number>, bodies: BodyState[]) {
      deliver(ctx, {
        type: MessageType.ROOM_JOINED,
        roomId: 'r1',
        clientId: 'c',
        simulationRunning: true,
        snapshot: snapshot(0, bodies),
        bodyIdMap,
      });
    }

    it('decodes a numeric-id ROOM_STATE using the map from ROOM_JOINED and merges it', () => {
      join({ box1: 0 }, [bodyState('box1', 0)]);
      const updates: RoomSnapshot[] = [];
      ctx.callbacks.onStateUpdate((s) => updates.push(s));

      // The server encodes body ids as indices once a map exists.
      deliver(ctx, {
        type: MessageType.ROOM_STATE,
        tick: 10,
        timestamp: 2000,
        bodies: [{ ...bodyState('box1', 4) }],
      }, new Map([['box1', 0]]));

      expect(updates).toHaveLength(1);
      expect(updates[0].tick).toBe(10);
      expect(updates[0].bodies[0].id).toBe('box1');
      expect(updates[0].bodies[0].position.x).toBeCloseTo(4, 3);
      expect(ctx.bodyState.fullStateMap.get('box1')!.position.x).toBeCloseTo(4, 3);
    });

    it('a position-only delta keeps the previously known rotation and velocity', () => {
      const initial = bodyState('box1', 0);
      initial.linVel = { x: 2, y: 0, z: 0 };
      join({ box1: 0 }, [initial]);

      deliver(ctx, {
        type: MessageType.ROOM_STATE,
        tick: 11,
        timestamp: 2016,
        bodies: [{ ...bodyState('box1', 5), linVel: { x: 99, y: 0, z: 0 }, fieldMask: FIELD_POSITION }],
      }, new Map([['box1', 0]]));

      const merged = ctx.bodyState.fullStateMap.get('box1')!;
      expect(merged.position.x).toBeCloseTo(5, 3);
      expect(merged.linVel.x).toBeCloseTo(2, 3);
    });

    it('feeds received states to the interpolator', () => {
      join({ box1: 0 }, [bodyState('box1', 0)]);
      deliver(ctx, {
        type: MessageType.ROOM_STATE,
        tick: 12,
        timestamp: 3000,
        bodies: [bodyState('box1', 7)],
      }, new Map([['box1', 0]]));

      const interp = ctx.reconciler.getInterpolator().getInterpolatedState('box1', 3000);
      expect(interp).not.toBeNull();
      expect(interp!.position.x).toBeCloseTo(7, 2);
    });
  });

  describe('bodies and constraints', () => {
    it('ADD_BODY records the body index and notifies listeners', () => {
      const added: string[] = [];
      ctx.callbacks.onBodyAdded((b) => added.push(b.id));
      deliver(ctx, { type: MessageType.ADD_BODY, body: descriptor('new1'), bodyIndex: 9 } as ServerMessage);
      expect(added).toEqual(['new1']);
      expect(ctx.bodyState.indexToId.get(9)).toBe('new1');
    });

    it('ADD_BODY without an index still notifies listeners', () => {
      const added: string[] = [];
      ctx.callbacks.onBodyAdded((b) => added.push(b.id));
      deliver(ctx, { type: MessageType.ADD_BODY, body: descriptor('new2') } as ServerMessage);
      expect(added).toEqual(['new2']);
      expect(ctx.bodyState.idToIndex.has('new2')).toBe(false);
    });

    it('REMOVE_BODY forgets the body state and notifies listeners', () => {
      ctx.bodyState.initFullState([bodyState('gone')]);
      const removed: string[] = [];
      ctx.callbacks.onBodyRemoved((id) => removed.push(id));
      deliver(ctx, { type: MessageType.REMOVE_BODY, bodyId: 'gone' } as ServerMessage);
      expect(removed).toEqual(['gone']);
      expect(ctx.bodyState.fullStateMap.has('gone')).toBe(false);
    });

    it('routes constraint add, update and remove to their listeners', () => {
      const log: string[] = [];
      ctx.callbacks.onConstraintAdded((c) => log.push(`add:${c.id}`));
      ctx.callbacks.onConstraintUpdated((id, u) => log.push(`update:${id}:${JSON.stringify(u)}`));
      ctx.callbacks.onConstraintRemoved((id) => log.push(`remove:${id}`));

      deliver(ctx, { type: MessageType.ADD_CONSTRAINT, constraint: constraint('c1') } as ServerMessage);
      deliver(ctx, { type: MessageType.UPDATE_CONSTRAINT, constraintId: 'c1', updates: { enabled: false } } as ServerMessage);
      deliver(ctx, { type: MessageType.REMOVE_CONSTRAINT, constraintId: 'c1' } as ServerMessage);

      expect(log).toEqual(['add:c1', 'update:c1:{"enabled":false}', 'remove:c1']);
    });

    it('COLLISION_EVENTS passes the events through', () => {
      const received: unknown[] = [];
      ctx.callbacks.onCollisionEvents((e) => received.push(...e));
      const event = {
        bodyIdA: 'a', bodyIdB: 'b', type: 'COLLISION_STARTED' as const,
        point: { x: 1, y: 2, z: 3 }, normal: { x: 0, y: 1, z: 0 }, impulse: 4.5,
      };
      deliver(ctx, { type: MessageType.COLLISION_EVENTS, tick: 3, events: [event] });
      expect(received).toEqual([event]);
    });
  });

  describe('queries and clock', () => {
    it('resolves pending shape cast, shape proximity and point proximity queries', async () => {
      const shape = { type: 'sphere' as const, params: { radius: 0.5 } };
      const origin = { x: 0, y: 0, z: 0 };
      const rot = { x: 0, y: 0, z: 0, w: 1 };
      const cast = ctx.queries.shapeCastQuery(shape, origin, { x: 1, y: 0, z: 0 }, rot);
      const prox = ctx.queries.shapeProximityQuery(shape, origin, rot, 2);
      const point = ctx.queries.pointProximityQuery(origin, 2);
      const ids = sent.map((m) => (m as { request: { queryId: number } }).request.queryId);

      deliver(ctx, { type: MessageType.SHAPE_CAST_RESPONSE, response: { queryId: ids[0], hit: true, hitBodyId: 'box1' } } as ServerMessage);
      deliver(ctx, { type: MessageType.SHAPE_PROXIMITY_RESPONSE, response: { queryId: ids[1], hit: false } } as ServerMessage);
      deliver(ctx, { type: MessageType.POINT_PROXIMITY_RESPONSE, response: { queryId: ids[2], hit: true, hitBodyId: 'box2' } } as ServerMessage);

      await expect(cast).resolves.toMatchObject({ hit: true, hitBodyId: 'box1' });
      await expect(prox).resolves.toMatchObject({ hit: false });
      await expect(point).resolves.toMatchObject({ hit: true, hitBodyId: 'box2' });
    });

    it('ignores a response for a query that is not pending', () => {
      expect(() => deliver(ctx, {
        type: MessageType.SHAPE_CAST_RESPONSE,
        response: { queryId: 12345, hit: false },
      } as ServerMessage)).not.toThrow();
    });

    it('CLOCK_SYNC_RESPONSE updates the clock estimate', () => {
      const spy = vi.spyOn(ctx.clockSync, 'handleResponse');
      deliver(ctx, { type: MessageType.CLOCK_SYNC_RESPONSE, clientTimestamp: Date.now() - 20, serverTimestamp: Date.now() });
      expect(spy).toHaveBeenCalledOnce();
      expect(ctx.clockSync.getRTT()).toBeGreaterThanOrEqual(0);
    });

    it('ERROR is reported on the console', () => {
      const err = vi.spyOn(console, 'error').mockImplementation(() => {});
      deliver(ctx, { type: MessageType.ERROR, message: 'Room not found' });
      expect(err).toHaveBeenCalledWith('Server error: Room not found');
    });

    it('ERROR fails a pending join (not logged), and a pending create when no join is waiting', () => {
      const err = vi.spyOn(console, 'error').mockImplementation(() => {});
      const joinReject = vi.fn();
      const createReject = vi.fn();
      ctx.state.joinResolve = vi.fn();
      ctx.state.joinReject = joinReject;
      ctx.state.createResolve = vi.fn();
      ctx.state.createReject = createReject;
      deliver(ctx, { type: MessageType.ERROR, message: 'Room "x" not found' });
      expect(joinReject).toHaveBeenCalledWith(new Error('Room "x" not found'));
      expect(ctx.state.joinResolve).toBeNull();
      expect(ctx.state.joinReject).toBeNull();
      expect(createReject).not.toHaveBeenCalled();
      deliver(ctx, { type: MessageType.ERROR, message: 'Room "x" already exists' });
      expect(createReject).toHaveBeenCalledWith(new Error('Room "x" already exists'));
      expect(ctx.state.createReject).toBeNull();
      expect(err).not.toHaveBeenCalled();
    });
  });

  describe('binary asset messages', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const indices = new Uint32Array([0, 1, 2]);

    it('MESH_BINARY', () => {
      const got = vi.fn();
      ctx.callbacks.onMeshBinary(got);
      dispatchBinaryMessage(encodeMeshBinary('box1', positions, undefined, undefined, undefined, indices), ctx);
      expect(got).toHaveBeenCalledWith(expect.objectContaining({ type: MessageType.MESH_BINARY, bodyId: 'box1' }));
      expect(Array.from(got.mock.calls[0][0].indices)).toEqual([0, 1, 2]);
    });

    it('GEOMETRY_DEF', () => {
      const got = vi.fn();
      ctx.callbacks.onGeometryDef(got);
      dispatchBinaryMessage(encodeGeometryDef('g1', positions, undefined, undefined, undefined, indices), ctx);
      expect(got).toHaveBeenCalledWith(expect.objectContaining({ hash: 'g1' }));
    });

    it('MESH_REF', () => {
      const got = vi.fn();
      ctx.callbacks.onMeshRef(got);
      dispatchBinaryMessage(encodeMeshRef('box1', 'g1', 'm1'), ctx);
      expect(got).toHaveBeenCalledWith(expect.objectContaining({ bodyId: 'box1', geometryHash: 'g1', materialHash: 'm1' }));
    });

    it('MATERIAL_DEF', () => {
      const got = vi.fn();
      ctx.callbacks.onMaterialDef(got);
      const c = { r: 0.5, g: 0.25, b: 1 };
      dispatchBinaryMessage(encodeMaterialDef({
        hash: 'm1', diffuseColor: c, specularColor: c, emissiveColor: c, ambientColor: c, alpha: 1, specularPower: 64,
      }), ctx);
      expect(got).toHaveBeenCalledWith(expect.objectContaining({ hash: 'm1', specularPower: 64 }));
    });

    it('PBR_MATERIAL_DEF', () => {
      const got = vi.fn();
      ctx.callbacks.onPBRMaterialDef(got);
      const c = { r: 1, g: 1, b: 1 };
      dispatchBinaryMessage(encodePBRMaterialDef({
        hash: 'p1', albedoColor: c, reflectivityColor: c, emissiveColor: c, ambientColor: c, alpha: 1,
        metallic: 0.5, roughness: 0.25, microSurface: 1, indexOfRefraction: 1.5,
        directIntensity: 1, environmentIntensity: 1, specularIntensity: 1,
      }), ctx);
      expect(got).toHaveBeenCalledWith(expect.objectContaining({ hash: 'p1', metallic: 0.5 }));
    });

    it('TEXTURE_DEF', () => {
      const got = vi.fn();
      ctx.callbacks.onTextureDef(got);
      dispatchBinaryMessage(encodeTextureDef('t1', new Uint8Array([1, 2, 3, 4])), ctx);
      expect(got).toHaveBeenCalledWith(expect.objectContaining({ hash: 't1' }));
      expect(Array.from(got.mock.calls[0][0].imageData)).toEqual([1, 2, 3, 4]);
    });

    it('asset messages do not fall through to the generic decoder', () => {
      const stateUpdate = vi.fn();
      ctx.callbacks.onStateUpdate(stateUpdate);
      dispatchBinaryMessage(encodeTextureDef('t2', new Uint8Array([9])), ctx);
      expect(stateUpdate).not.toHaveBeenCalled();
    });
  });

  describe('malformed input', () => {
    it('throws on garbage bytes so the caller can log and drop the message', () => {
      // SyncClient wraps dispatch in try/catch and logs a warning; the handler itself must not swallow errors.
      expect(() => dispatchBinaryMessage(new Uint8Array([0x02, 0xc1, 0xff, 0x00]), ctx)).toThrow();
    });

    it('throws on a truncated state message', () => {
      const full = encodeMessage({
        type: MessageType.ROOM_STATE, tick: 1, timestamp: 1, bodies: [bodyState('box1')],
      } as ServerMessage);
      expect(() => dispatchBinaryMessage(full.subarray(0, 6), ctx)).toThrow();
    });
  });
});
