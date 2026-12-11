/**
 * What the server's query responses contain, as measured on Babylon's Havok
 * plugin (the client's queries-real.test.ts checks the local plugin against
 * the same numbers, and that both agree).
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import type { BodyDescriptor, ShapeDescriptor, Vec3 } from '@rapierphysicsplugin/shared';
import { PhysicsWorld } from '../physics-world/index.js';
import { silentLogger } from '../logger.js';

const identity = { x: 0, y: 0, z: 0, w: 1 };
const sphere: ShapeDescriptor = { type: 'sphere', params: { radius: 0.5 } };
const v = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
/** A static 2 m cube. */
const cube = (id: string, position: Vec3, extra: Partial<BodyDescriptor> = {}): BodyDescriptor => ({
  id, motionType: 'static', position, rotation: identity,
  shape: { type: 'box', params: { halfExtents: v(1, 1, 1) } }, ...extra,
});
const near = (actual: Vec3 | undefined, x: number, y: number, z: number, digits = 3) => {
  expect(actual!.x).toBeCloseTo(x, digits);
  expect(actual!.y).toBeCloseTo(y, digits);
  expect(actual!.z).toBeCloseTo(z, digits);
};

let w: PhysicsWorld;
beforeAll(async () => { await RAPIER.init(); });
beforeEach(() => { w = new PhysicsWorld(RAPIER, v(0, 0, 0), silentLogger); });
afterEach(() => w.destroy());

describe('server query results (Havok numbers in comments)', () => {
  it('pointProximity: surface point, outward normal, distance', () => {
    w.addBody(cube('box', v(0, 0, 0)));
    w.step();
    const r = w.pointProximity({ queryId: 3, position: v(3, 0, 0), maxDistance: 5 });
    expect(r).toMatchObject({ queryId: 3, hit: true, hitBodyId: 'box' });
    expect(r.distance).toBeCloseTo(2, 4); // Havok 2.000
    near(r.point, 1, 0, 0);
    near(r.normal, 1, 0, 0); // Havok (1, 0, 0); the server used to answer (-1, 0, 0)
    expect(w.pointProximity({ queryId: 3, position: v(3, 0, 0), maxDistance: 1 })).toEqual({ queryId: 3, hit: false });
  });

  it('pointProximity inside a body: negative distance, surface point, outward normal', () => {
    w.addBody(cube('box', v(0, 0, 0)));
    w.step();
    const r = w.pointProximity({ queryId: 1, position: v(0.2, 0, 0), maxDistance: 0.1 });
    expect(r.hit).toBe(true);
    expect(r.distance).toBeCloseTo(-0.8, 4); // Havok -0.800 (was 0)
    near(r.point, 1, 0, 0); // Havok (1, 0, 0) (was the query point)
    near(r.normal, 1, 0, 0);
  });

  it('shapeCast: fraction, point on the body, the body\'s outward normal', () => {
    w.addBody(cube('box', v(0, 0, 0)));
    w.step();
    const r = w.shapeCast({ queryId: 1, shape: sphere, startPosition: v(5, 0, 0), endPosition: v(0, 0, 0), rotation: identity });
    expect(r).toMatchObject({ hit: true, hitBodyId: 'box' });
    expect(r.fraction).toBeCloseTo(0.7, 4); // Havok 0.700
    near(r.point, 1, 0, 0, 2);
    near(r.normal, 1, 0, 0);
  });

  it('a body added since the last step gives the same kind of answer, also when it is turned', () => {
    w.addBody(cube('box', v(0, 0, 0)));
    w.step();
    // A quarter turn about z: the body's own axes no longer match the world's.
    const s = Math.SQRT1_2;
    w.addBody(cube('late', v(0, 6, 0), { rotation: { x: 0, y: 0, z: s, w: s } }));
    const c = w.shapeCast({ queryId: 1, shape: sphere, startPosition: v(0, 10, 0), endPosition: v(0, 6, 0), rotation: identity });
    expect(c).toMatchObject({ hit: true, hitBodyId: 'late' });
    expect(c.fraction).toBeCloseTo(0.625, 4); // Havok 0.625
    near(c.point, 0, 7, 0, 2); // Havok (0, 7, 0); was the point on the ball, (0, -0.5, 0)
    near(c.normal, 0, 1, 0); // Havok (0, 1, 0); was (0, -1, 0)
    const p = w.shapeProximity({ queryId: 1, shape: sphere, position: v(0, 8, 0), rotation: identity, maxDistance: 1.5 });
    expect(p.distance).toBeCloseTo(0.5, 4); // Havok 0.500
    near(p.point, 0, 7, 0);
    near(p.normal, 0, 1, 0);
    const q = w.pointProximity({ queryId: 1, position: v(0, 8, 0), maxDistance: 1.5 });
    expect(q.distance).toBeCloseTo(1, 4); // Havok 1.000
    near(q.normal, 0, 1, 0);
  });
});
