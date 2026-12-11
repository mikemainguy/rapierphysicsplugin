/**
 * Raycasts through Babylon's public API on a NullEngine scene with real Rapier.
 * Expected results follow Babylon's Havok plugin (raycast + _populateHitData).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  NullEngine, Scene, Vector3, Quaternion, Matrix, MeshBuilder, TransformNode, PhysicsBody, PhysicsMotionType,
  PhysicsShapeBox, PhysicsShapeMesh, PhysicsRaycastResult,
} from '@babylonjs/core';
import type { PhysicsShape, IRaycastQuery } from '@babylonjs/core';
import type { PhysicsEngine } from '@babylonjs/core/Physics/v2/physicsEngine';
import { RapierPlugin } from '../plugin.js';

let engine: NullEngine;
let scene: Scene;
let plugin: RapierPlugin;

beforeAll(async () => {
  await RAPIER.init();
  engine = new NullEngine();
  engine.getCaps().instancedArrays = true; // for thin instances
  scene = new Scene(engine);
  plugin = new RapierPlugin(RAPIER, new Vector3(0, -9.81, 0));
  scene.enablePhysics(new Vector3(0, -9.81, 0), plugin as never);
});

afterAll(() => {
  scene.dispose();
  engine.dispose();
});

const bodies: PhysicsBody[] = [];
afterEach(() => {
  for (const b of bodies.splice(0)) b.dispose();
});

const unitBox = () => new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(1, 1, 1), scene);

function staticBody(shape: PhysicsShape, position: Vector3): PhysicsBody {
  const node = new TransformNode('n', scene);
  node.position.copyFrom(position);
  const body = new PhysicsBody(node, PhysicsMotionType.STATIC, false, scene);
  body.shape = shape;
  bodies.push(body);
  return body;
}

/** A downward ray at x, from y=10 to y=-10. */
function castDown(x: number, query?: IRaycastQuery, result: PhysicsRaycastResult | PhysicsRaycastResult[] = new PhysicsRaycastResult()) {
  plugin.world.step();
  (scene.getPhysicsEngine() as PhysicsEngine).raycastToRef(new Vector3(x, 10, 0), new Vector3(x, -10, 0), result as never, query);
  return result;
}

describe('raycast (single result)', () => {
  it('reports the hit body and shape, point, normal and distance from the ray start', () => {
    const shape = unitBox();
    const body = staticBody(shape, new Vector3(3, 0, 0));
    const r = castDown(3) as PhysicsRaycastResult;
    expect(r.hasHit).toBe(true);
    expect(r.body).toBe(body);
    expect(r.shape).toBe(shape);
    expect(r.bodyIndex).toBeUndefined();
    expect(r.hitPointWorld.y).toBeCloseTo(0.5, 4);
    expect(r.hitNormalWorld.y).toBeCloseTo(1, 4);
    expect(r.hitDistance).toBeCloseTo(9.5, 4); // from (3,10,0), not from the origin
    expect(r.triangleIndex).toBe(-1);
  });

  it('reports the nearest of two stacked bodies', () => {
    staticBody(unitBox(), new Vector3(0, 0, 0));
    const top = staticBody(unitBox(), new Vector3(0, 3, 0));
    expect((castDown(0) as PhysicsRaycastResult).body).toBe(top);
  });

  it('misses cleanly and clears a previous hit', () => {
    staticBody(unitBox(), new Vector3(0, 0, 0));
    const r = castDown(0) as PhysicsRaycastResult;
    castDown(5, undefined, r);
    expect(r.hasHit).toBe(false);
    expect(r.body).toBeUndefined();
  });

  it('honours ignoreBody', () => {
    const bottom = staticBody(unitBox(), new Vector3(0, 0, 0));
    const top = staticBody(unitBox(), new Vector3(0, 3, 0));
    expect((castDown(0, { ignoreBody: top }) as PhysicsRaycastResult).body).toBe(bottom);
  });

  it('skips triggers when shouldHitTriggers is false', () => {
    const solid = staticBody(unitBox(), new Vector3(0, 0, 0));
    const triggerShape = unitBox();
    triggerShape.isTrigger = true;
    const trigger = staticBody(triggerShape, new Vector3(0, 3, 0));
    expect((castDown(0) as PhysicsRaycastResult).body).toBe(trigger);
    expect((castDown(0, { shouldHitTriggers: false }) as PhysicsRaycastResult).body).toBe(solid);
  });

  it('filters by membership and collideWith', () => {
    const a = unitBox();
    a.filterMembershipMask = 0b01;
    const b = unitBox();
    b.filterMembershipMask = 0b10;
    const bottom = staticBody(a, new Vector3(0, 0, 0));
    staticBody(b, new Vector3(0, 3, 0));
    expect((castDown(0, { membership: 0b11, collideWith: 0b01 }) as PhysicsRaycastResult).body).toBe(bottom);
  });

  it('reports the triangle index on mesh shapes', () => {
    const m = MeshBuilder.CreateBox('m', { size: 1 }, scene);
    const body = staticBody(new PhysicsShapeMesh(m, scene), new Vector3(0, 0, 0));
    const r = castDown(0.2) as PhysicsRaycastResult;
    expect(r.body).toBe(body);
    // Babylon's box: 12 triangles, two per face; face 4 (triangles 8 and 9) is the top.
    expect([8, 9]).toContain(r.triangleIndex);
    const idx = m.getIndices()!;
    const pos = m.getVerticesData('position')!;
    for (let k = 0; k < 3; k++) expect(pos[idx[r.triangleIndex * 3 + k] * 3 + 1]).toBeCloseTo(0.5); // all corners on top
    m.dispose();
  });

  it('reports the thin instance index', () => {
    const m = MeshBuilder.CreateBox('inst', { size: 1 }, scene);
    m.thinInstanceAdd([Matrix.Translation(-3, 0, 0), Matrix.Translation(3, 0, 0)]);
    const body = new PhysicsBody(m, PhysicsMotionType.STATIC, false, scene);
    bodies.push(body);
    body.shape = unitBox();
    const left = castDown(-3) as PhysicsRaycastResult;
    const right = castDown(3) as PhysicsRaycastResult;
    expect(left.body).toBe(body);
    expect(left.bodyIndex).toBe(0);
    expect(right.bodyIndex).toBe(1);
    m.dispose();
  });
});

describe('raycast (array of results)', () => {
  const stack = () => [0, 3, 6].map((y) => staticBody(unitBox(), new Vector3(0, y, 0)));
  // Compare by name: a failing toEqual on PhysicsBody objects tries to print the whole scene.
  const names = (bs: Array<PhysicsBody | undefined>) => bs.map((b) => b?.transformNode.position.y ?? 'none');

  it('an empty array gets one result per hit, nearest first, each with its body', () => {
    const [low, mid, high] = stack();
    const results: PhysicsRaycastResult[] = [];
    castDown(0, undefined, results);
    expect(names(results.map((r) => r.body))).toEqual(names([high, mid, low]));
    expect(results.map((r) => +r.hitDistance.toFixed(3))).toEqual([3.5, 6.5, 9.5]);
    expect(results.every((r) => r.shape !== undefined)).toBe(true);
  });

  it('a pre-sized array is filled nearest first and extra hits are dropped', () => {
    const [, mid, high] = stack();
    const results = [new PhysicsRaycastResult(), new PhysicsRaycastResult()];
    castDown(0, undefined, results);
    expect(names(results.map((r) => r.body))).toEqual(names([high, mid]));
  });

  it('unused slots are reset', () => {
    const [only] = [staticBody(unitBox(), new Vector3(0, 0, 0))];
    const results = [new PhysicsRaycastResult(), new PhysicsRaycastResult(), new PhysicsRaycastResult()];
    castDown(0, undefined, results);
    expect(results[0].body === only).toBe(true);
    expect(results[1].hasHit).toBe(false);
    expect(results[2].hasHit).toBe(false);
  });

  it('honours ignoreBody', () => {
    const [low, mid, high] = stack();
    const results: PhysicsRaycastResult[] = [];
    castDown(0, { ignoreBody: mid }, results);
    expect(names(results.map((r) => r.body))).toEqual(names([high, low]));
  });
});

describe('raycast at bodies added since the last step (Havok finds them at once)', () => {
  /** A step through the plugin, as a frame does: Rapier's own queries then know every body made so far. */
  const frame = () => (scene.getPhysicsEngine() as unknown as { _step(dt: number): void })._step(1 / 60);
  /** A downward ray at x, from y=10 to y=-10, with no step first. */
  function castDownNow(x: number, query?: IRaycastQuery, result: PhysicsRaycastResult | PhysicsRaycastResult[] = new PhysicsRaycastResult()) {
    (scene.getPhysicsEngine() as PhysicsEngine).raycastToRef(new Vector3(x, 10, 0), new Vector3(x, -10, 0), result as never, query);
    return result;
  }
  /** By identity: a failing toBe on a PhysicsBody tries to print the whole scene. */
  const expectBody = (r: PhysicsRaycastResult | PhysicsRaycastResult[], body: PhysicsBody) =>
    expect((r as PhysicsRaycastResult).body === body ? 'that body' : (r as PhysicsRaycastResult).hasHit ? 'another body' : 'no hit').toBe('that body');
  const heights = (results: PhysicsRaycastResult[]) => results.map((r) => r.body?.transformNode.position.y ?? 'none');

  it('hits a body made this frame, with point, normal, distance, body and shape', () => {
    frame();
    const shape = unitBox();
    const body = staticBody(shape, new Vector3(3, 0, 0));
    const r = castDownNow(3) as PhysicsRaycastResult;
    expect(r.hasHit).toBe(true); // was a miss until the next step
    expectBody(r, body);
    expect(r.shape === shape).toBe(true);
    expect(r.hitPointWorld.y).toBeCloseTo(0.5, 4);
    expect(r.hitNormalWorld.y).toBeCloseTo(1, 4);
    expect(r.hitDistance).toBeCloseTo(9.5, 4);
    frame();
    expect((castDownNow(3) as PhysicsRaycastResult).hitDistance).toBeCloseTo(9.5, 4); // and the same once stepped
  });

  it('picks the nearest of old and new bodies, whichever is on top', () => {
    const old = staticBody(unitBox(), new Vector3(0, 0, 0));
    frame();
    const above = staticBody(unitBox(), new Vector3(0, 3, 0));
    expectBody(castDownNow(0), above);
    above.dispose();
    expectBody(castDownNow(0), old); // a removed new body is forgotten
    const oldTop = staticBody(unitBox(), new Vector3(5, 3, 0));
    frame();
    staticBody(unitBox(), new Vector3(5, 0, 0));
    expectBody(castDownNow(5), oldTop);
  });

  it('applies ignoreBody, shouldHitTriggers and the membership filter to new bodies', () => {
    frame();
    const solid = staticBody(unitBox(), new Vector3(0, 0, 0));
    const triggerShape = unitBox();
    triggerShape.isTrigger = true;
    const trigger = staticBody(triggerShape, new Vector3(0, 3, 0));
    expectBody(castDownNow(0), trigger);
    expectBody(castDownNow(0, { shouldHitTriggers: false }), solid);
    expectBody(castDownNow(0, { ignoreBody: trigger }), solid);

    const a = unitBox();
    a.filterMembershipMask = 0b01;
    const b = unitBox();
    b.filterMembershipMask = 0b10;
    const bottom = staticBody(a, new Vector3(6, 0, 0));
    staticBody(b, new Vector3(6, 3, 0));
    expectBody(castDownNow(6, { membership: 0b11, collideWith: 0b01 }), bottom);
    expect((castDownNow(6, { membership: 0b11, collideWith: 0b100 }) as PhysicsRaycastResult).hasHit).toBe(false);
  });

  it('reports the triangle index and the thin instance index for new bodies', () => {
    frame();
    const m = MeshBuilder.CreateBox('m', { size: 1 }, scene);
    staticBody(new PhysicsShapeMesh(m, scene), new Vector3(0, 0, 0));
    expect([8, 9]).toContain((castDownNow(0.2) as PhysicsRaycastResult).triangleIndex);
    const inst = MeshBuilder.CreateBox('inst', { size: 1 }, scene);
    inst.thinInstanceAdd([Matrix.Translation(-3, 0, 0), Matrix.Translation(3, 0, 0)]);
    const body = new PhysicsBody(inst, PhysicsMotionType.STATIC, false, scene);
    bodies.push(body);
    body.shape = unitBox();
    const right = castDownNow(3) as PhysicsRaycastResult;
    expectBody(right, body);
    expect(right.bodyIndex).toBe(1);
    m.dispose();
    inst.dispose();
  });

  it('an array of results mixes old and new bodies, nearest first, each once', () => {
    staticBody(unitBox(), new Vector3(0, 0, 0));
    staticBody(unitBox(), new Vector3(0, 6, 0));
    frame();
    staticBody(unitBox(), new Vector3(0, 3, 0));
    staticBody(unitBox(), new Vector3(0, 9, 0));
    const results: PhysicsRaycastResult[] = [];
    castDownNow(0, undefined, results);
    expect(heights(results)).toEqual([9, 6, 3, 0]);
    expect(results.map((r) => +r.hitDistance.toFixed(3))).toEqual([0.5, 3.5, 6.5, 9.5]);
    // Stepping the world directly, as a character controller does, must not make new bodies count twice.
    plugin.world.step();
    const again: PhysicsRaycastResult[] = [];
    castDownNow(0, undefined, again);
    expect(heights(again)).toEqual([9, 6, 3, 0]);
    const two = [new PhysicsRaycastResult(), new PhysicsRaycastResult()];
    castDownNow(0, undefined, two);
    expect(heights(two)).toEqual([9, 6]);
  });
});
