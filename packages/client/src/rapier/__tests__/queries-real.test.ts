/**
 * Shape casts and proximity queries on real Rapier through Babylon's API,
 * checked against numbers measured on Babylon's Havok plugin, plus a check
 * that the server answers the same queries the same way.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  NullEngine, Scene, Vector3, Quaternion, TransformNode, PhysicsBody, PhysicsMotionType,
  PhysicsShapeBox, PhysicsShapeSphere, PhysicsShapeMesh, MeshBuilder, ProximityCastResult, ShapeCastResult,
} from '@babylonjs/core';
import type { PhysicsShape } from '@babylonjs/core';
import { PhysicsWorld, silentLogger } from '@rapierphysicsplugin/server';
import type { ShapeDescriptor } from '@rapierphysicsplugin/shared';
import { RapierPlugin } from '../plugin.js';

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const I = Quaternion.Identity();
let engine: NullEngine;
let scene: Scene;
let plugin: RapierPlugin;

beforeAll(async () => {
  await RAPIER.init();
  engine = new NullEngine();
});
afterAll(() => engine.dispose());
afterEach(() => scene?.dispose());

function fresh() {
  scene = new Scene(engine);
  plugin = new RapierPlugin(RAPIER, V(0, 0, 0));
  scene.enablePhysics(V(0, 0, 0), plugin as never);
}
const step = () => (scene.getPhysicsEngine() as unknown as { _step(dt: number): void })._step(1 / 60);

/** A static 2 m cube. */
function box(name: string, at: Vector3, trigger = false): PhysicsBody {
  const node = new TransformNode(name, scene);
  node.position.copyFrom(at);
  node.rotationQuaternion = Quaternion.Identity();
  const body = new PhysicsBody(node, PhysicsMotionType.STATIC, false, scene);
  const shape = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), V(2, 2, 2), scene);
  if (trigger) shape.isTrigger = true;
  body.shape = shape;
  return body;
}
const ball = (center = Vector3.Zero()) => new PhysicsShapeSphere(center, 0.5, scene);
const near = (v: Vector3, x: number, y: number, z: number, digits = 3) => {
  expect(v.x).toBeCloseTo(x, digits);
  expect(v.y).toBeCloseTo(y, digits);
  expect(v.z).toBeCloseTo(z, digits);
};
/** Rapier finds a cast's contact point by iteration: good to a few millimetres. */
const CAST = 2;

function point(position: Vector3, maxDistance: number, extra: object = {}): ProximityCastResult {
  const result = new ProximityCastResult();
  plugin.pointProximity({ position, maxDistance, collisionFilter: { membership: 0xffff, collideWith: 0xffff }, shouldHitTriggers: false, ...extra }, result);
  return result;
}
function proximity(shape: PhysicsShape, position: Vector3, maxDistance: number, extra: object = {}) {
  const input = new ProximityCastResult();
  const hit = new ProximityCastResult();
  plugin.shapeProximity({ shape, position, rotation: I, maxDistance, shouldHitTriggers: false, ...extra }, input, hit);
  return { input, hit };
}
function cast(shape: PhysicsShape, startPosition: Vector3, endPosition: Vector3, extra: object = {}) {
  const input = new ShapeCastResult();
  const hit = new ShapeCastResult();
  plugin.shapeCast({ shape, startPosition, endPosition, rotation: I, shouldHitTriggers: false, ...extra }, input, hit);
  return { input, hit };
}

describe('pointProximity (Havok numbers in comments)', () => {
  it('gives the closest surface point, the outward normal and the distance', () => {
    fresh();
    const b = box('box', V(0, 0, 0));
    step();
    const fromX = point(V(3, 0, 0), 5);
    expect(fromX.hasHit).toBe(true);
    expect(fromX.hitDistance).toBeCloseTo(2, 4); // Havok 2.000
    near(fromX.hitPoint, 1, 0, 0); // Havok (1, 0, 0)
    near(fromX.hitNormal, 1, 0, 0); // Havok (1, 0, 0): out of the body
    expect(fromX.body).toBe(b);
    const fromY = point(V(0, 2.5, 0), 5);
    expect(fromY.hitDistance).toBeCloseTo(1.5, 4);
    near(fromY.hitNormal, 0, 1, 0);
    const onSurface = point(V(1, 0, 0), 5);
    expect(onSurface.hitDistance).toBeCloseTo(0, 5);
    near(onSurface.hitNormal, 1, 0, 0); // Havok (1, 0, 0), not a made-up direction
  });

  it('a point inside a body gets the surface point, the outward normal and a negative distance, whatever maxDistance is', () => {
    fresh();
    box('box', V(0, 0, 0));
    step();
    for (const maxDistance of [5, 0.1]) {
      const r = point(V(0.2, 0, 0), maxDistance);
      expect(r.hasHit).toBe(true);
      expect(r.hitDistance).toBeCloseTo(-0.8, 4); // Havok -0.800 (was 0)
      near(r.hitPoint, 1, 0, 0); // Havok (1, 0, 0) (was the query point)
      near(r.hitNormal, 1, 0, 0); // Havok (1, 0, 0)
    }
  });

  it('misses beyond maxDistance, skips ignoreBody, and picks the nearest', () => {
    fresh();
    const b = box('box', V(0, 0, 0));
    const far = box('far', V(-6, 0, 0));
    step();
    expect(point(V(3, 0, 0), 1).hasHit).toBe(false);
    const other = point(V(3, 0, 0), 20, { ignoreBody: b });
    expect(other.body).toBe(far);
    expect(other.hitDistance).toBeCloseTo(8, 4); // Havok 8.000
    near(other.hitPoint, -5, 0, 0);
  });
});

describe('shapeProximity (Havok numbers in comments)', () => {
  it('fills the hit result in world space and the input result in the shape\'s space', () => {
    fresh();
    const b = box('box', V(0, 0, 0));
    step();
    const { input, hit } = proximity(ball(), V(3, 0, 0), 5);
    expect(hit.hasHit).toBe(true); // never hit before: the shape was read from the wrong field
    expect(hit.hitDistance).toBeCloseTo(1.5, 4); // Havok 1.500
    near(hit.hitPoint, 1, 0, 0); // Havok (1, 0, 0)
    near(hit.hitNormal, 1, 0, 0); // Havok (1, 0, 0)
    expect(hit.body).toBe(b);
    expect(input.hitDistance).toBeCloseTo(1.5, 4);
    near(input.hitPoint, -0.5, 0, 0); // Havok (-0.5, 0, 0): on the ball, in its own space
    near(input.hitNormal, -1, 0, 0); // Havok (-1, 0, 0): toward the body
  });

  it('a rotated query shape reports its side in its own space', () => {
    fresh();
    box('box', V(0, 0, 0));
    step();
    const slab = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), V(0.5, 1, 1.5), scene);
    const quarterTurn = Quaternion.RotationAxis(V(0, 0, 1), Math.PI / 2); // the slab's +y face now looks along world -x
    const { input, hit } = proximity(slab, V(3, 0, 0), 5, { rotation: quarterTurn });
    expect(hit.hitDistance).toBeCloseTo(1.5, 4); // Havok 1.500
    expect(hit.hitPoint.x).toBeCloseTo(1, 3);
    near(hit.hitNormal, 1, 0, 0);
    expect(input.hitPoint.y).toBeCloseTo(0.5, 3); // Havok y 0.500
    near(input.hitNormal, 0, 1, 0); // Havok (0, 1, 0)
  });

  it('a shape with its own centre keeps it', () => {
    fresh();
    box('box', V(0, 0, 0));
    step();
    const { input, hit } = proximity(ball(V(0, 0.5, 0)), V(3, 0, 0), 5);
    expect(hit.hitDistance).toBeCloseTo(1.5, 4);
    near(hit.hitPoint, 1, 0.5, 0);
    near(input.hitPoint, -0.5, 0.5, 0); // on the ball, which is centred at (0, 0.5, 0) in the shape
    // Out of reach of the 2 m cube once the centre is above its top: 2 m up, the gap is no longer 1.5 m.
    expect(proximity(ball(V(0, 3, 0)), V(3, 0, 0), 1.6).hit.hasHit).toBe(false);
  });

  it('overlap gives a negative distance; out of range, ignoreBody and meshes behave', () => {
    fresh();
    const b = box('box', V(0, 0, 0));
    const far = box('far', V(-6, 0, 0));
    step();
    expect(proximity(ball(), V(1.2, 0, 0), 5).hit.hitDistance).toBeCloseTo(-0.3, 4); // Havok -0.300
    expect(proximity(ball(), V(3, 0, 0), 1).hit.hasHit).toBe(false);
    const other = proximity(ball(), V(3, 0, 0), 20, { ignoreBody: b }).hit;
    expect(other.body).toBe(far);
    expect(other.hitDistance).toBeCloseTo(7.5, 4); // Havok 7.500
    near(other.hitNormal, 1, 0, 0);
    // Rapier cannot measure a mesh against the world: no hit, no crash.
    const mesh = new PhysicsShapeMesh(MeshBuilder.CreateBox('m', { size: 1 }, scene), scene);
    expect(proximity(mesh, V(3, 0, 0), 5).hit.hasHit).toBe(false);
  });
});

describe('shapeCast (Havok numbers in comments)', () => {
  it('reports the fraction, the body\'s side in world space and the shape\'s side in its own space', () => {
    fresh();
    const b = box('box', V(0, 0, 0));
    step();
    const { input, hit } = cast(ball(), V(5, 0, 0), V(0, 0, 0));
    expect(hit.hasHit).toBe(true); // never hit before
    expect(hit.hitFraction).toBeCloseTo(0.7, 4); // Havok 0.700
    near(hit.hitPoint, 1, 0, 0, CAST); // Havok (1, 0, 0)
    near(hit.hitNormal, 1, 0, 0); // Havok (1, 0, 0)
    expect(hit.body).toBe(b);
    expect(input.hitFraction).toBeCloseTo(0.7, 4);
    near(input.hitPoint, -0.5, 0, 0, CAST); // Havok (-0.5, 0, 0)
    near(input.hitNormal, -1, 0, 0); // Havok (-1, 0, 0)
  });

  it('a rotated shape reports its side in its own space', () => {
    fresh();
    box('box', V(0, 0, 0));
    step();
    const slab = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), V(0.5, 1, 1.5), scene);
    const { input, hit } = cast(slab, V(5, 0, 0), V(0, 0, 0), { rotation: Quaternion.RotationAxis(V(0, 0, 1), Math.PI / 2) });
    expect(hit.hitFraction).toBeCloseTo(0.7, 4); // Havok 0.700
    near(hit.hitNormal, 1, 0, 0);
    expect(input.hitPoint.y).toBeCloseTo(0.5, 3); // Havok y 0.500
    near(input.hitNormal, 0, 1, 0); // Havok (0, 1, 0)
  });

  it('a short cast misses, a cast from inside hits at once, and ignoreBody passes through', () => {
    fresh();
    const b = box('box', V(0, 0, 0));
    const far = box('far', V(-6, 0, 0));
    step();
    expect(cast(ball(), V(5, 0, 0), V(3, 0, 0)).hit.hasHit).toBe(false);
    expect(cast(ball(), V(5, 0, 0), V(5, 0, 0)).hit.hasHit).toBe(false);
    const inside = cast(ball(), V(1.2, 0, 0), V(-3, 0, 0)).hit;
    expect(inside.hasHit).toBe(true);
    expect(inside.hitFraction).toBeCloseTo(0, 5); // Havok 0.000
    const through = cast(ball(), V(5, 0, 0), V(-8, 0, 0), { ignoreBody: b }).hit;
    expect(through.body).toBe(far);
    expect(through.hitFraction).toBeCloseTo(0.731, 3); // Havok 0.731
    near(through.hitPoint, -5, 0, 0, CAST);
  });
});

describe('what the queries can see (as Havok)', () => {
  it('triggers are hit only with shouldHitTriggers: true', () => {
    fresh();
    box('zone', V(0, 0, 0), true);
    step();
    for (const [shouldHitTriggers, expected] of [[undefined, false], [false, false], [true, true]] as const) {
      expect(point(V(3, 0, 0), 5, { shouldHitTriggers }).hasHit).toBe(expected);
      expect(proximity(ball(), V(3, 0, 0), 5, { shouldHitTriggers }).hit.hasHit).toBe(expected);
      expect(cast(ball(), V(5, 0, 0), V(0, 0, 0), { shouldHitTriggers }).hit.hasHit).toBe(expected);
    }
  });

  it('a body added since the last step is found, and before any step at all', () => {
    fresh();
    expect(point(V(0, 8, 0), 1.5).hasHit).toBe(false); // empty world, never stepped: no crash
    const first = box('first', V(0, 0, 0));
    expect(point(V(3, 0, 0), 5).body).toBe(first); // Havok finds it before the first step (we did not)
    step();
    const late = box('late', V(0, 6, 0));
    const p = point(V(0, 8, 0), 1.5);
    expect(p.body).toBe(late);
    expect(p.hitDistance).toBeCloseTo(1, 4); // Havok 1.000
    near(p.hitNormal, 0, 1, 0);
    const s = proximity(ball(), V(0, 8, 0), 1.5);
    expect(s.hit.body).toBe(late);
    expect(s.hit.hitDistance).toBeCloseTo(0.5, 4); // Havok 0.500
    near(s.input.hitPoint, 0, -0.5, 0);
    const c = cast(ball(), V(0, 10, 0), V(0, 6, 0));
    expect(c.hit.body).toBe(late);
    expect(c.hit.hitFraction).toBeCloseTo(0.625, 4); // Havok 0.625
    near(c.hit.hitPoint, 0, 7, 0, CAST);
    near(c.hit.hitNormal, 0, 1, 0);
    step();
    expect(point(V(0, 8, 0), 1.5).body).toBe(late); // and still, once stepped
  });

  it('a removed body is not found, with or without a step, and an emptied world is safe', () => {
    fresh();
    const b = box('box', V(0, 0, 0));
    step();
    b.dispose();
    expect(point(V(3, 0, 0), 5).hasHit).toBe(false);
    expect(proximity(ball(), V(3, 0, 0), 5).hit.hasHit).toBe(false);
    expect(cast(ball(), V(5, 0, 0), V(0, 0, 0)).hit.hasHit).toBe(false);
    step();
    expect(point(V(3, 0, 0), 5).hasHit).toBe(false);
  });
});

describe('the server answers the same queries the same way', () => {
  const cube: ShapeDescriptor = { type: 'box', params: { halfExtents: { x: 1, y: 1, z: 1 } } };
  const sphere: ShapeDescriptor = { type: 'sphere', params: { radius: 0.5 } };
  const identity = { x: 0, y: 0, z: 0, w: 1 };

  it('point, normal, distance and fraction agree between the local plugin and a PhysicsWorld', async () => {
    fresh();
    box('box', V(0, 0, 0));
    step();
    const world = new PhysicsWorld(RAPIER, { x: 0, y: 0, z: 0 }, silentLogger);
    world.addBody({ id: 'box', shape: cube, motionType: 'static', position: { x: 0, y: 0, z: 0 }, rotation: identity });
    world.step();
    const strip = <T extends object>(r: T) => { const { queryId: _q, hitBody: _b, hitBodyId: _i, ...rest } = r as Record<string, unknown>; return rest; };

    for (const position of [{ x: 3, y: 0, z: 0 }, { x: 0.2, y: 0, z: 0 }, { x: 0, y: -4, z: 0 }]) {
      const local = strip(await plugin.pointProximityAsync(position, 5));
      const server = strip(world.pointProximity({ queryId: 1, position, maxDistance: 5 }));
      expect(local.hit).toBe(true);
      expect(server).toEqual(local); // the normals used to point opposite ways
    }
    const outward = await plugin.pointProximityAsync({ x: 3, y: 0, z: 0 }, 5);
    expect(outward.normal!.x).toBeCloseTo(1, 4); // Havok (1, 0, 0)
    expect(world.pointProximity({ queryId: 1, position: { x: 3, y: 0, z: 0 }, maxDistance: 5 }).normal!.x).toBeCloseTo(1, 4);

    for (const position of [{ x: 3, y: 0, z: 0 }, { x: 1.2, y: 0, z: 0 }]) {
      const local = strip(await plugin.shapeProximityAsync(sphere, position, identity, 5));
      expect(local.hit).toBe(true);
      expect(strip(world.shapeProximity({ queryId: 1, shape: sphere, position, rotation: identity, maxDistance: 5 }))).toEqual(local);
    }
    const start = { x: 5, y: 0, z: 0 }, end = { x: 0, y: 0, z: 0 };
    const local = strip(await plugin.shapeCastAsync(sphere, start, end, identity));
    expect(local).toMatchObject({ hit: true, normal: { x: 1, y: 0, z: 0 } });
    expect(local.fraction).toBeCloseTo(0.7, 4);
    expect(strip(world.shapeCast({ queryId: 1, shape: sphere, startPosition: start, endPosition: end, rotation: identity }))).toEqual(local);
    world.destroy();
  });
});
