/**
 * Submerged volume, centre of buoyancy and silhouette area for each shape,
 * against closed-form values.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { fluidGeometry, submerged, projectedArea, topY } from '../fluid-geometry.js';

let world: RAPIER.World;
let rb: RAPIER.RigidBody;
beforeAll(async () => {
  await RAPIER.init();
  world = new RAPIER.World({ x: 0, y: 0, z: 0 });
  rb = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
});

const O = { x: 0, y: 0, z: 0 };
const I = { x: 0, y: 0, z: 0, w: 1 };
const tilt = (deg: number) => ({ x: 0, y: 0, z: Math.sin((deg * Math.PI) / 360), w: Math.cos((deg * Math.PI) / 360) });
const geometry = (desc: RAPIER.ColliderDesc) => fluidGeometry(RAPIER, world.createCollider(desc, rb));

const cubePoints = new Float32Array([-.5, -.5, -.5, .5, -.5, -.5, -.5, .5, -.5, .5, .5, -.5, -.5, -.5, .5, .5, -.5, .5, -.5, .5, .5, .5, .5, .5]);
const cubeTriangles = new Uint32Array([0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5]);

describe('submerged volume', () => {
  it('box: exact at any depth and tilt', () => {
    const g = geometry(RAPIER.ColliderDesc.cuboid(0.5, 1, 1.5)); // 1 × 2 × 3
    expect(submerged(g, O, I, Infinity).volume).toBeCloseTo(6, 9);
    expect(submerged(g, O, I, -0.25).volume).toBeCloseTo(2.25, 9);
    expect(submerged(g, O, I, -0.25).centroid.y).toBeCloseTo(-0.625, 9);
    expect(submerged(g, O, tilt(45), 0).volume).toBeCloseTo(3, 9); // symmetric: half
    expect(submerged(g, O, I, -5).volume).toBe(0);
  });

  it('sphere: the spherical cap formula, centroid 3r/8 below the centre at half depth', () => {
    const g = geometry(RAPIER.ColliderDesc.ball(1));
    const d = 0.75;
    expect(submerged(g, O, I, -0.25).volume).toBeCloseTo((Math.PI * d * d * (3 - d)) / 3, 9);
    expect(submerged(g, O, I, 0).centroid.y).toBeCloseTo(-3 / 8, 9);
  });

  it("cylinder and capsule: within 0.6% of exact", () => {
    const cyl = geometry(RAPIER.ColliderDesc.cylinder(1, 0.5)); // along y, 2 m long
    expect(cyl.volume).toBeCloseTo(Math.PI * 0.25 * 2, 9);
    expect(submerged(cyl, O, I, -0.25).volume / (0.75 * Math.PI * 0.25)).toBeCloseTo(1, 2);
    const cap = geometry(RAPIER.ColliderDesc.capsule(1, 0.5));
    const exact = (2 / 3) * Math.PI * 0.125 + 0.75 * Math.PI * 0.25; // hemisphere + 0.75 m of cylinder
    expect(Math.abs(submerged(cap, O, I, -0.25).volume / exact - 1)).toBeLessThan(0.006);
    expect(submerged(cap, O, tilt(90), 0).volume / cap.volume).toBeCloseTo(0.5, 6);
  });

  it('closed triangle mesh: exact; convex hull: sampled, within 2%', () => {
    const mesh = geometry(RAPIER.ColliderDesc.trimesh(cubePoints, cubeTriangles));
    expect(mesh.kind).toBe('poly');
    expect(submerged(mesh, O, I, -0.25).volume).toBeCloseTo(0.25, 9);
    expect(submerged(mesh, O, tilt(30), 0.1).volume).toBeCloseTo(submerged(geometry(RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5)), O, tilt(30), 0.1).volume, 9);
    const hull = geometry(RAPIER.ColliderDesc.convexHull(cubePoints)!);
    expect(hull.kind).toBe('samples');
    for (const level of [-0.37, -0.25, 0.08, 0.31]) {
      expect(Math.abs(submerged(hull, O, I, level).volume - (level + 0.5))).toBeLessThan(0.02);
    }
  });

  it('an open mesh has no volume (drag only)', () => {
    const plane = geometry(RAPIER.ColliderDesc.trimesh(new Float32Array([-1, 0, -1, 1, 0, -1, -1, 0, 1, 1, 0, 1]), new Uint32Array([0, 2, 1, 1, 2, 3])));
    expect(plane.kind).toBe('none');
    expect(submerged(plane, O, I, 10).volume).toBe(0);
  });
});

describe('silhouette and surface', () => {
  it('box silhouette is exact from any direction', () => {
    const g = geometry(RAPIER.ColliderDesc.cuboid(0.5, 1, 1.5));
    expect(projectedArea(g, I, { x: 1, y: 0, z: 0 })).toBeCloseTo(6, 9);
    expect(projectedArea(g, I, { x: 0, y: 1, z: 0 })).toBeCloseTo(3, 9);
    const d = Math.SQRT1_2;
    expect(projectedArea(g, I, { x: d, y: d, z: 0 })).toBeCloseTo(d * 6 + d * 3, 9);
  });

  it('the surface is the top of the region\'s shape', () => {
    const g = geometry(RAPIER.ColliderDesc.cuboid(10, 2, 10));
    expect(topY(g, { x: 0, y: -2, z: 0 }, I)).toBeCloseTo(0, 9);
    expect(topY(geometry(RAPIER.ColliderDesc.ball(3)), { x: 0, y: 1, z: 0 }, I)).toBeCloseTo(4, 9);
  });
});
