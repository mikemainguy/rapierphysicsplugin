import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import type { BodyDescriptor, ShapeDescriptor } from '@rapierphysicsplugin/shared';
import { PhysicsWorld } from '../physics-world/index.js';
import { silentLogger } from '../logger.js';

const rot = { x: 0, y: 0, z: 0, w: 1 };
const sphere = (radius: number): ShapeDescriptor => ({ type: 'sphere', params: { radius } });
const box = (id: string, x: number, extra: Partial<BodyDescriptor> = {}): BodyDescriptor => ({
  id,
  shape: { type: 'box', params: { halfExtents: { x: 0.5, y: 0.5, z: 0.5 } } },
  motionType: 'static',
  position: { x, y: 0, z: 0 },
  rotation: rot,
  ...extra,
});

describe('shapeProximity', () => {
  let w: PhysicsWorld;

  beforeAll(async () => {
    await RAPIER.init();
  });

  beforeEach(() => {
    w = new PhysicsWorld(RAPIER, undefined, silentLogger);
  });

  afterEach(() => {
    w.destroy();
  });

  const query = (x: number, maxDistance: number, shape = sphere(0.25), ignoreBodyId?: string) =>
    w.shapeProximity({ queryId: 7, shape, position: { x, y: 0, z: 0 }, rotation: rot, maxDistance, ignoreBodyId });

  it('finds a separated body within range, with distance, point and normal', () => {
    w.addBody(box('t', 3)); // face at x = 2.5
    w.step();
    const res = query(2, 1); // sphere surface at 2.25: gap 0.25
    expect(res).toMatchObject({ queryId: 7, hit: true, hitBodyId: 't' });
    expect(res.distance).toBeCloseTo(0.25, 4);
    expect(res.point!.x).toBeCloseTo(2.5, 4);
    expect(res.normal!.x).toBeCloseTo(-1, 4); // the body's surface normal, pointing out of it (as Havok's hit result)
  });

  it('reports a negative distance for an overlapping shape, as Havok does', () => {
    w.addBody(box('t', 3));
    w.step();
    const res = query(2.6, 1); // sphere surface at 2.85, 0.35 past the face
    expect(res).toMatchObject({ hit: true, hitBodyId: 't' });
    expect(res.distance).toBeCloseTo(-0.35, 4);
    expect(res.point!.x).toBeCloseTo(2.5, 4);
    expect(res.normal!.x).toBeCloseTo(-1, 4);
  });

  it('reports no hit beyond maxDistance', () => {
    w.addBody(box('t', 3));
    w.step();
    expect(query(1, 1)).toEqual({ queryId: 7, hit: false }); // gap 1.25 > 1
  });

  it('picks the nearest of several bodies', () => {
    w.addBody(box('near', 3));
    w.addBody(box('far', -4));
    w.step();
    expect(query(1, 5)).toMatchObject({ hit: true, hitBodyId: 'near' });
    expect(query(-1, 5)).toMatchObject({ hit: true, hitBodyId: 'far' });
  });

  it('respects ignoreBodyId', () => {
    w.addBody(box('near', 3));
    w.addBody(box('far', -4));
    w.step();
    expect(query(1, 5, sphere(0.25), 'near')).toMatchObject({ hit: true, hitBodyId: 'far' });
  });

  it('works for a rotated box query shape whose corner reaches the body', () => {
    w.addBody(box('t', 3));
    w.step();
    // Unit box rotated 45° about z: its corner reaches sqrt(0.5) ≈ 0.707 along x.
    const s = Math.SQRT1_2;
    const res = w.shapeProximity({
      queryId: 1, shape: { type: 'box', params: { halfExtents: { x: 0.5, y: 0.5, z: 0.5 } } },
      position: { x: 1.5, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: Math.sin(Math.PI / 8), w: Math.cos(Math.PI / 8) }, maxDistance: 1,
    });
    expect(res).toMatchObject({ hit: true, hitBodyId: 't' });
    expect(res.distance).toBeCloseTo(2.5 - (1.5 + s), 3);
  });

  it('finds bodies added since the last step and skips removed ones', () => {
    w.addBody(box('old', -10));
    w.step();
    w.addBody(box('new', 3));
    expect(query(2, 1)).toMatchObject({ hit: true, hitBodyId: 'new' });
    w.removeBody('new');
    expect(query(2, 1)).toEqual({ queryId: 7, hit: false });
  });

  it('is safe on an empty world and returns no hit for unsupported query shapes', () => {
    expect(query(0, 10)).toEqual({ queryId: 7, hit: false });
    w.addBody(box('t', 3));
    w.step();
    expect(w.shapeProximity({
      queryId: 2, shape: { type: 'mesh', params: { vertices: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) } },
      position: { x: 2.6, y: 0, z: 0 }, rotation: rot, maxDistance: 1,
    })).toEqual({ queryId: 2, hit: false });
  });
});
