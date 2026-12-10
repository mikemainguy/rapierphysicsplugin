import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PhysicsShapeType } from '@babylonjs/core';
import type { RapierPluginState } from '../types.js';
import { shapeCast, shapeCastLocal } from '../query-ops.js';

// --- Mock @babylonjs/core ---

vi.mock('@babylonjs/core', () => {
  class Vector3 {
    constructor(public x = 0, public y = 0, public z = 0) {}
    subtract(o: Vector3) { return new Vector3(this.x - o.x, this.y - o.y, this.z - o.z); }
    length() { return Math.sqrt(this.x ** 2 + this.y ** 2 + this.z ** 2); }
    normalize() {
      const l = this.length();
      return l > 0 ? new Vector3(this.x / l, this.y / l, this.z / l) : new Vector3();
    }
  }
  return {
    Vector3,
    PhysicsShapeType: { BOX: 0, SPHERE: 1, CAPSULE: 2, CYLINDER: 3, CONVEX_HULL: 4, MESH: 5, HEIGHTFIELD: 6 },
  };
});

vi.mock('@babylonjs/core/Physics/shapeCastResult', () => ({
  ShapeCastResult: class {
    body: any = null; shape: any = null;
    setHitData = vi.fn();
    setHitFraction = vi.fn();
  },
}));

vi.mock('@babylonjs/core/Physics/proximityCastResult', () => ({
  ProximityCastResult: class {
    body: any = null; shape: any = null;
    setHitData = vi.fn();
    setHitDistance = vi.fn();
  },
}));

// --- Helpers ---

function makeRapier() {
  return {
    Vector3: class { constructor(public x = 0, public y = 0, public z = 0) {} },
    Quaternion: class { constructor(public x = 0, public y = 0, public z = 0, public w = 1) {} },
    Ray: class {
      origin: any; dir: any;
      constructor(origin: any, dir: any) { this.origin = origin; this.dir = dir; }
      pointAt(t: number) {
        return { x: this.origin.x + this.dir.x * t, y: this.origin.y + this.dir.y * t, z: this.origin.z + this.dir.z * t };
      }
    },
    Cuboid: class { constructor(public hx: number, public hy: number, public hz: number) {} },
    Ball: class { constructor(public radius: number) {} },
    Capsule: class { constructor(public halfHeight: number, public radius: number) {} },
    Cylinder: class { constructor(public halfHeight: number, public radius: number) {} },
    ConvexPolyhedron: class { constructor(public vertices: any, public indices: any) {} },
    QueryFilterFlags: { EXCLUDE_SENSORS: 1 },
  } as any;
}

function makeState(overrides: Partial<RapierPluginState> = {}): RapierPluginState {
  return {
    rapier: makeRapier(),
    world: {
      castRayAndGetNormal: vi.fn(),
      castShape: vi.fn(),
      projectPoint: vi.fn(),
    } as any,
    shapeTypeMap: new Map(),
    shapeToColliderDesc: new Map(),
    shapeRawData: new Map(),
    bodyToRigidBody: new Map(),
    colliderHandleToBody: new Map(),
    bodyToShape: new Map(),
    ...overrides,
  } as any;
}

function v3(x: number, y: number, z: number) {
  const { Vector3 } = require('@babylonjs/core');
  return new Vector3(x, y, z);
}

// --- Tests ---

describe('query-ops (rapier)', () => {
  beforeEach(() => vi.clearAllMocks());

  // raycast is tested against real Babylon + Rapier in raycast-real.test.ts.

  describe('shapeCast', () => {
    it('returns early if shape is unsupported', () => {
      const state = makeState();
      const query = {
        shape: {},
        startPosition: v3(0, 0, 0),
        endPosition: v3(0, 10, 0),
        rotation: { x: 0, y: 0, z: 0, w: 1 },
      } as any;
      const inputResult = { setHitData: vi.fn(), setHitFraction: vi.fn() } as any;
      const hitResult = { setHitData: vi.fn(), setHitFraction: vi.fn() } as any;

      shapeCast(state, query, inputResult, hitResult);

      expect(state.world.castShape).not.toHaveBeenCalled();
    });

    it('returns early when maxToi is 0', () => {
      const state = makeState();
      const shape = {} as any;
      state.shapeTypeMap.set(shape, PhysicsShapeType.BOX);
      state.shapeToColliderDesc.set(shape, { halfExtents: { x: 1, y: 1, z: 1 } } as any);

      const query = {
        shape,
        startPosition: v3(5, 5, 5),
        endPosition: v3(5, 5, 5), // same = zero distance
        rotation: { x: 0, y: 0, z: 0, w: 1 },
      } as any;

      shapeCast(state, query, {} as any, {} as any);

      expect(state.world.castShape).not.toHaveBeenCalled();
    });

    it('sets hit data on both results when hit found', () => {
      const state = makeState();
      const shape = {} as any;
      state.shapeTypeMap.set(shape, PhysicsShapeType.SPHERE);
      state.shapeToColliderDesc.set(shape, { radius: 1 } as any);

      const mockBody = {} as any;
      const mockShape = {} as any;
      state.colliderHandleToBody.set(42, mockBody);
      state.bodyToShape.set(mockBody, mockShape);

      (state.world.castShape as any).mockReturnValue({
        time_of_impact: 3,
        normal1: { x: 0, y: 1, z: 0 },
        normal2: { x: 0, y: -1, z: 0 },
        witness1: { x: 0, y: 3, z: 0 },
        witness2: { x: 0, y: 3, z: 0 },
        collider: { handle: 42 },
      });

      const query = {
        shape,
        startPosition: v3(0, 0, 0),
        endPosition: v3(0, 10, 0),
        rotation: { x: 0, y: 0, z: 0, w: 1 },
      } as any;

      const inputResult = { setHitData: vi.fn(), setHitFraction: vi.fn() } as any;
      const hitResult = { setHitData: vi.fn(), setHitFraction: vi.fn(), body: null, shape: null } as any;

      shapeCast(state, query, inputResult, hitResult);

      expect(inputResult.setHitData).toHaveBeenCalled();
      expect(inputResult.setHitFraction).toHaveBeenCalledWith(0.3);
      expect(hitResult.setHitData).toHaveBeenCalled();
      expect(hitResult.body).toBe(mockBody);
      expect(hitResult.shape).toBe(mockShape);
    });

    it('excludes ignoreBody rigid body', () => {
      const state = makeState();
      const shape = {} as any;
      state.shapeTypeMap.set(shape, PhysicsShapeType.SPHERE);
      state.shapeToColliderDesc.set(shape, { radius: 1 } as any);

      const ignoreBody = {} as any;
      const rb = {} as any;
      state.bodyToRigidBody.set(ignoreBody, rb);
      (state.world.castShape as any).mockReturnValue(null);

      const query = {
        shape,
        startPosition: v3(0, 0, 0),
        endPosition: v3(0, 10, 0),
        rotation: { x: 0, y: 0, z: 0, w: 1 },
        ignoreBody,
      } as any;

      shapeCast(state, query, { setHitData: vi.fn(), setHitFraction: vi.fn() } as any, { setHitData: vi.fn(), setHitFraction: vi.fn() } as any);

      const call = (state.world.castShape as any).mock.calls[0];
      expect(call[call.length - 1]).toBe(rb);
    });
  });

  describe('createRapierShape (via shapeCast)', () => {
    const shapeTypes = [
      { type: PhysicsShapeType.BOX, desc: { halfExtents: { x: 1, y: 2, z: 3 } }, name: 'box' },
      { type: PhysicsShapeType.SPHERE, desc: { radius: 5 }, name: 'sphere' },
      { type: PhysicsShapeType.CAPSULE, desc: { radius: 1, halfHeight: 2 }, name: 'capsule' },
      { type: PhysicsShapeType.CYLINDER, desc: { radius: 1, halfHeight: 3 }, name: 'cylinder' },
    ];

    for (const { type, desc, name } of shapeTypes) {
      it(`creates ${name} shape`, () => {
        const state = makeState();
        const shape = {} as any;
        state.shapeTypeMap.set(shape, type);
        state.shapeToColliderDesc.set(shape, desc as any);
        (state.world.castShape as any).mockReturnValue(null);

        const query = {
          shape,
          startPosition: v3(0, 0, 0),
          endPosition: v3(0, 10, 0),
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        } as any;

        shapeCast(state, query, { setHitData: vi.fn(), setHitFraction: vi.fn() } as any, { setHitData: vi.fn(), setHitFraction: vi.fn() } as any);

        expect(state.world.castShape).toHaveBeenCalled();
      });
    }

    it('creates convex hull shape from raw data', () => {
      const state = makeState();
      const shape = {} as any;
      state.shapeTypeMap.set(shape, PhysicsShapeType.CONVEX_HULL);
      state.shapeToColliderDesc.set(shape, {} as any);
      state.shapeRawData.set(shape, { vertices: new Float32Array([0, 1, 2]) } as any);
      (state.world.castShape as any).mockReturnValue(null);

      const query = {
        shape,
        startPosition: v3(0, 0, 0),
        endPosition: v3(0, 10, 0),
        rotation: { x: 0, y: 0, z: 0, w: 1 },
      } as any;

      shapeCast(state, query, { setHitData: vi.fn(), setHitFraction: vi.fn() } as any, { setHitData: vi.fn(), setHitFraction: vi.fn() } as any);

      expect(state.world.castShape).toHaveBeenCalled();
    });

    it('returns null for mesh shape type', () => {
      const state = makeState();
      const shape = {} as any;
      state.shapeTypeMap.set(shape, PhysicsShapeType.MESH);
      state.shapeToColliderDesc.set(shape, {} as any);

      const query = {
        shape,
        startPosition: v3(0, 0, 0),
        endPosition: v3(0, 10, 0),
        rotation: { x: 0, y: 0, z: 0, w: 1 },
      } as any;

      shapeCast(state, query, { setHitData: vi.fn(), setHitFraction: vi.fn() } as any, { setHitData: vi.fn(), setHitFraction: vi.fn() } as any);

      expect(state.world.castShape).not.toHaveBeenCalled();
    });
  });

  // Proximity queries are tested against real Rapier in query-ops-proximity.test.ts.

  describe('shapeCastLocal', () => {
    it('returns hit with correct fields', () => {
      const state = makeState();
      state.bodyToId = new Map();

      const mockBody = {} as any;
      const mockShape = {} as any;
      state.colliderHandleToBody.set(42, mockBody);
      state.bodyToShape.set(mockBody, mockShape);
      state.bodyToId.set(mockBody, 'test-body-1');

      (state.world.castShape as any).mockReturnValue({
        time_of_impact: 5,
        normal1: { x: 0, y: 1, z: 0 },
        normal2: { x: 0, y: -1, z: 0 },
        witness1: { x: 0, y: 5, z: 0 },
        witness2: { x: 0, y: 5, z: 0 },
        collider: { handle: 42 },
      });

      const result = shapeCastLocal(
        state,
        { type: 'sphere', params: { radius: 0.5 } },
        { x: 0, y: 10, z: 0 },
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: 0, w: 1 },
      );

      expect(result.hit).toBe(true);
      expect(result.hitBodyId).toBe('test-body-1');
      expect(result.hitBody).toBe(mockBody);
      expect(result.fraction).toBe(0.5);
      expect(result.point).toEqual({ x: 0, y: 5, z: 0 });
      expect(result.normal).toEqual({ x: 0, y: 1, z: 0 });
    });

    it('returns no hit when nothing is struck', () => {
      const state = makeState();
      state.bodyToId = new Map();
      (state.world.castShape as any).mockReturnValue(null);

      const result = shapeCastLocal(
        state,
        { type: 'sphere', params: { radius: 0.5 } },
        { x: 0, y: 10, z: 0 },
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: 0, w: 1 },
      );

      expect(result.hit).toBe(false);
      expect(result.hitBody).toBeUndefined();
    });

    it('returns no hit for unsupported shape type', () => {
      const state = makeState();
      state.bodyToId = new Map();

      const result = shapeCastLocal(
        state,
        { type: 'mesh', params: { vertices: new Float32Array(), indices: new Uint32Array() } },
        { x: 0, y: 10, z: 0 },
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: 0, w: 1 },
      );

      expect(result.hit).toBe(false);
    });

    it('returns no hit when start equals end', () => {
      const state = makeState();
      state.bodyToId = new Map();

      const result = shapeCastLocal(
        state,
        { type: 'sphere', params: { radius: 0.5 } },
        { x: 0, y: 5, z: 0 },
        { x: 0, y: 5, z: 0 },
        { x: 0, y: 0, z: 0, w: 1 },
      );

      expect(result.hit).toBe(false);
    });

    it('excludes body by ignoreBodyId', () => {
      const state = makeState();
      state.bodyToId = new Map();
      const ignoreBody = {} as any;
      const rb = {} as any;
      state.bodyIdToPhysicsBody = new Map([['ignore-id', ignoreBody]]);
      state.bodyToRigidBody.set(ignoreBody, rb);
      (state.world.castShape as any).mockReturnValue(null);

      shapeCastLocal(
        state,
        { type: 'sphere', params: { radius: 0.5 } },
        { x: 0, y: 10, z: 0 },
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: 0, w: 1 },
        'ignore-id',
      );

      const call = (state.world.castShape as any).mock.calls[0];
      expect(call[call.length - 1]).toBe(rb);
    });

    it('creates correct shapes for each descriptor type', () => {
      const cases = [
        { type: 'box' as const, params: { halfExtents: { x: 1, y: 2, z: 3 } } },
        { type: 'sphere' as const, params: { radius: 1 } },
        { type: 'capsule' as const, params: { halfHeight: 1, radius: 0.5 } },
        { type: 'cylinder' as const, params: { halfHeight: 2, radius: 0.5 } },
        { type: 'convex_hull' as const, params: { vertices: new Float32Array([0, 1, 2]) } },
      ];

      for (const shapeDesc of cases) {
        const state = makeState();
        state.bodyToId = new Map();
        (state.world.castShape as any).mockReturnValue(null);

        shapeCastLocal(
          state,
          shapeDesc,
          { x: 0, y: 10, z: 0 },
          { x: 0, y: 0, z: 0 },
          { x: 0, y: 0, z: 0, w: 1 },
        );

        expect(state.world.castShape).toHaveBeenCalled();
      }
    });
  });

});
