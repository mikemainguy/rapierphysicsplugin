import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import type { RapierPluginState } from '../types.js';
import { shapeProximity, pointProximity, shapeProximityLocal, pointProximityLocal } from '../query-ops.js';

// Babylon is only needed for result containers; Rapier is real.
vi.mock('@babylonjs/core', () => {
  class Vector3 {
    constructor(public x = 0, public y = 0, public z = 0) {}
  }
  return {
    Vector3,
    PhysicsShapeType: { BOX: 0, SPHERE: 1, CAPSULE: 2, CYLINDER: 3, CONVEX_HULL: 4, MESH: 5, HEIGHTFIELD: 6 },
  };
});
vi.mock('@babylonjs/core/Physics/shapeCastResult', () => ({ ShapeCastResult: class {} }));
vi.mock('@babylonjs/core/Physics/proximityCastResult', () => ({ ProximityCastResult: class {} }));

const SPHERE = 1;
const rot = { x: 0, y: 0, z: 0, w: 1 };

/** A plugin state around a real Rapier world, with the maps query-ops reads. */
function makeState() {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const state = {
    rapier: RAPIER,
    world,
    shapeTypeMap: new Map(),
    shapeToColliderDesc: new Map(),
    shapeRawData: new Map(),
    bodyToRigidBody: new Map(),
    colliderHandleToBody: new Map(),
    bodyToShape: new Map(),
    bodyIdToPhysicsBody: new Map(),
    bodyToId: new Map(),
  } as unknown as RapierPluginState;

  /** Add a fixed unit box at x and register it like the plugin does. */
  const addBox = (id: string, x: number) => {
    const rb = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(x, 0, 0));
    const col = world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5), rb);
    const body = { id } as never;
    const shape = { id: `${id}-shape` } as never;
    state.bodyToRigidBody.set(body, rb);
    state.colliderHandleToBody.set(col.handle, body);
    state.bodyToShape.set(body, shape);
    state.bodyIdToPhysicsBody.set(id, body);
    state.bodyToId.set(body, id);
    return { body, rb };
  };

  /** A Babylon-style sphere query shape. */
  const sphereShape = (radius: number) => {
    const shape = {} as never;
    state.shapeTypeMap.set(shape, SPHERE as never);
    state.shapeToColliderDesc.set(shape, { radius } as never);
    return shape;
  };

  return { state, world, addBox, sphereShape };
}

const result = () => ({ setHitData: vi.fn(), setHitDistance: vi.fn(), body: null as unknown, shape: null as unknown });

describe('client proximity queries against real Rapier', () => {
  let h: ReturnType<typeof makeState>;

  beforeAll(async () => {
    await RAPIER.init();
  });

  beforeEach(() => {
    h = makeState();
  });

  afterEach(() => {
    h.world.free();
  });

  describe('pointProximityLocal', () => {
    it('is safe on an empty world, before and after a step', () => {
      expect(pointProximityLocal(h.state, { x: 0, y: 0, z: 0 }, 5)).toEqual({ queryId: 0, hit: false });
      h.world.step();
      expect(pointProximityLocal(h.state, { x: 0, y: 0, z: 0 }, 5)).toEqual({ queryId: 0, hit: false });
      expect(() => h.world.step()).not.toThrow();
    });

    it('is safe after the only body is removed, and never reports it', () => {
      const { rb } = h.addBox('only', 3);
      h.world.step();
      h.world.removeRigidBody(rb);
      expect(pointProximityLocal(h.state, { x: 1.5, y: 0, z: 0 }, 5)).toEqual({ queryId: 0, hit: false });
      expect(() => h.world.step()).not.toThrow();
    });

    it('finds the nearest body within range with distance', () => {
      h.addBox('near', 3);
      h.addBox('far', -4);
      h.world.step();
      const res = pointProximityLocal(h.state, { x: 1.5, y: 0, z: 0 }, 5);
      expect(res).toMatchObject({ hit: true, hitBodyId: 'near' });
      expect(res.distance).toBeCloseTo(1, 4);
      expect(pointProximityLocal(h.state, { x: 1.5, y: 0, z: 0 }, 0.5)).toEqual({ queryId: 0, hit: false });
    });

    it('respects ignoreBodyId', () => {
      h.addBox('near', 3);
      h.addBox('far', -4);
      h.world.step();
      expect(pointProximityLocal(h.state, { x: 1.5, y: 0, z: 0 }, 10, 'near')).toMatchObject({ hit: true, hitBodyId: 'far' });
    });
  });

  describe('shapeProximityLocal', () => {
    const sphere = { type: 'sphere' as const, params: { radius: 0.25 } };

    it('finds a separated body within range (previously never reported a hit)', () => {
      h.addBox('t', 3);
      h.world.step();
      const res = shapeProximityLocal(h.state, sphere, { x: 2, y: 0, z: 0 }, rot, 1);
      expect(res).toMatchObject({ hit: true, hitBodyId: 't' });
      expect(res.distance).toBeCloseTo(0.25, 4);
      expect(res.point!.x).toBeCloseTo(2.5, 4);
      expect(res.normal!.x).toBeCloseTo(1, 4);
    });

    it('reports distance 0 when overlapping and no hit beyond range', () => {
      h.addBox('t', 3);
      h.world.step();
      expect(shapeProximityLocal(h.state, sphere, { x: 2.6, y: 0, z: 0 }, rot, 1)).toMatchObject({ hit: true, distance: 0 });
      expect(shapeProximityLocal(h.state, sphere, { x: 1, y: 0, z: 0 }, rot, 1)).toEqual({ queryId: 0, hit: false });
    });

    it('is safe on an empty world', () => {
      expect(shapeProximityLocal(h.state, sphere, { x: 0, y: 0, z: 0 }, rot, 5)).toEqual({ queryId: 0, hit: false });
    });
  });

  describe('Babylon-style pointProximity and shapeProximity', () => {
    it('pointProximity fills the result and does not crash on an empty world', () => {
      const empty = result();
      pointProximity(h.state, { position: { x: 0, y: 0, z: 0 }, maxDistance: 5 } as never, empty as never);
      expect(empty.setHitData).not.toHaveBeenCalled();

      const { body } = h.addBox('t', 3);
      h.world.step();
      const r = result();
      pointProximity(h.state, { position: { x: 1.5, y: 0, z: 0 }, maxDistance: 5 } as never, r as never);
      expect(r.setHitDistance).toHaveBeenCalledWith(expect.closeTo(1, 4));
      expect(r.body).toBe(body);
    });

    it('shapeProximity fills both results for a separated body', () => {
      const { body } = h.addBox('t', 3);
      h.world.step();
      const input = result();
      const hit = result();
      shapeProximity(h.state, { shape: h.sphereShape(0.25), position: { x: 2, y: 0, z: 0 }, rotation: rot, maxDistance: 1 } as never, input as never, hit as never);

      expect(input.setHitDistance).toHaveBeenCalledWith(expect.closeTo(0.25, 4));
      expect(hit.setHitDistance).toHaveBeenCalledWith(expect.closeTo(0.25, 4));
      // Input result is on the query sphere's surface; hit result on the box face.
      const [, inputPoint] = input.setHitData.mock.calls[0];
      const [, hitPoint] = hit.setHitData.mock.calls[0];
      expect(inputPoint.x).toBeCloseTo(2.25, 4);
      expect(hitPoint.x).toBeCloseTo(2.5, 4);
      expect(hit.body).toBe(body);
    });

    it('shapeProximity leaves results untouched when nothing is in range', () => {
      h.addBox('t', 3);
      h.world.step();
      const input = result();
      const hit = result();
      shapeProximity(h.state, { shape: h.sphereShape(0.25), position: { x: 0, y: 0, z: 0 }, rotation: rot, maxDistance: 1 } as never, input as never, hit as never);
      expect(input.setHitData).not.toHaveBeenCalled();
      expect(hit.body).toBeNull();
    });
  });
});
