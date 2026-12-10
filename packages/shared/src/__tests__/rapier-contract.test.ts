/**
 * Rapier behaviours this project relies on, checked directly against Rapier.
 *
 * When upgrading @dimforge/rapier3d-compat / -simd-compat, a failure here names
 * the exact assumption the new version breaks, before it shows up as a subtle
 * bug in the plugin or server. Each test says which code depends on it.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { loadRapier } from '../rapier-loader.js';
import { ComputeBackend } from '../constants.js';

beforeAll(async () => {
  await RAPIER.init();
});

describe('Rapier contract', () => {
  it('both builds load through loadRapier and simulate (rapier-loader.ts)', async () => {
    for (const backend of [ComputeBackend.WASM_COMPAT, ComputeBackend.WASM_SIMD]) {
      const R = await loadRapier({ backend });
      const world = new R.World({ x: 0, y: -9.81, z: 0 });
      const rb = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0, 5, 0));
      world.createCollider(R.ColliderDesc.ball(0.5), rb);
      for (let i = 0; i < 10; i++) world.step();
      expect(rb.translation().y).toBeLessThan(5);
      world.free();
    }
  });

  it('ray hits on a trimesh report the triangle index, back faces as index + triangleCount (client raycast triangleIndex)', () => {
    // Rapier 0.21.0 reports featureId 0 for every triangle; client/rapier/query-ops.ts meshTriangleIndex depends on this.
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 });
    const v = new Float32Array([
      -1, 0.5, -1, 1, 0.5, -1, 1, 0.5, 1, -1, 0.5, 1, // top quad (faces up)
      -1, -0.5, -1, 1, -0.5, -1, 1, -0.5, 1, -1, -0.5, 1, // bottom quad (faces down)
    ]);
    const idx = new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7]);
    world.createCollider(RAPIER.ColliderDesc.trimesh(v, idx), world.createRigidBody(RAPIER.RigidBodyDesc.fixed()));
    world.step();
    const hit = (x: number, fromY: number) => {
      const h = world.castRayAndGetNormal(new RAPIER.Ray({ x, y: fromY, z: 0.3 }, { x: 0, y: Math.sign(-fromY), z: 0 }), 20, true)!;
      return { type: h.featureType, id: h.featureId };
    };
    // From above: triangles 0 and 1 of the top quad, seen from their front.
    expect(hit(0.5, 5)).toEqual({ type: RAPIER.FeatureType.Face, id: 0 });
    expect(hit(-0.5, 5)).toEqual({ type: RAPIER.FeatureType.Face, id: 1 });
    // From below: the top quad's triangles hidden; bottom quad triangles 2 and 3, front faces (they face down).
    expect(hit(0.5, -5)).toEqual({ type: RAPIER.FeatureType.Face, id: 2 });
    expect(hit(-0.5, -5)).toEqual({ type: RAPIER.FeatureType.Face, id: 3 });
    world.free();
  });

  it('a ray from behind a triangle reports it as index + triangleCount', () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 });
    // One upward-facing triangle; cast from below so the ray meets its back side.
    const v = new Float32Array([-1, 0, -1, -1, 0, 1, 1, 0, 0]);
    world.createCollider(RAPIER.ColliderDesc.trimesh(v, new Uint32Array([0, 1, 2])), world.createRigidBody(RAPIER.RigidBodyDesc.fixed()));
    world.step();
    const up = world.castRayAndGetNormal(new RAPIER.Ray({ x: 0, y: 5, z: 0 }, { x: 0, y: -1, z: 0 }), 20, true)!;
    const down = world.castRayAndGetNormal(new RAPIER.Ray({ x: 0, y: -5, z: 0 }, { x: 0, y: 1, z: 0 }), 20, true)!;
    const ids = [up.featureId, down.featureId].sort();
    expect(ids).toEqual([0, 1]); // one side is 0, the other 0 + 1 triangle
    world.free();
  });

  it('collidersWithAabbIntersectingAabb is safe on empty, never-stepped and just-removed worlds (proximity queries)', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    const find = () => {
      const out: number[] = [];
      world.collidersWithAabbIntersectingAabb({ x: 0, y: 0, z: 0 }, { x: 5, y: 5, z: 5 }, (c) => { out.push(c.handle); return true; });
      return out;
    };
    expect(find()).toEqual([]);
    const rb = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5), rb);
    expect(() => find()).not.toThrow(); // not yet stepped: may or may not include it
    world.step();
    expect(find()).toHaveLength(1);
    world.removeRigidBody(rb);
    expect(() => find()).not.toThrow();
    expect(() => world.step()).not.toThrow();
    world.free();
  });

  it('Collider.contactShape measures separation and penetration (shape proximity)', () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 });
    const col = world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5), world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(3, 0, 0)));
    world.step();
    const ball = new RAPIER.Ball(0.25);
    const rot = { x: 0, y: 0, z: 0, w: 1 };
    const apart = col.contactShape(ball, { x: 2, y: 0, z: 0 }, rot, 1)!;
    expect(apart.distance).toBeCloseTo(0.25, 4);
    expect(apart.point1.x).toBeCloseTo(2.5, 4); // on the collider
    expect(apart.normal2.x).toBeCloseTo(1, 4); // from the query shape toward the collider
    expect(col.contactShape(ball, { x: 2.6, y: 0, z: 0 }, rot, 1)!.distance).toBeLessThan(0);
    expect(col.contactShape(ball, { x: 1, y: 0, z: 0 }, rot, 1)).toBeNull();
    world.free();
  });

  it('collider pose relative to its body can be set after creation (client containers)', () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 });
    const rb = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, 1, 0));
    const col = world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5), rb);
    col.setTranslationWrtParent({ x: 2, y: 0, z: 0 });
    world.step();
    expect(col.translation()).toMatchObject({ x: 2, y: 1, z: 0 });
    expect(col.translationWrtParent()).toMatchObject({ x: 2, y: 0, z: 0 });
    world.free();
  });
  it('contactPair gives contact points in each collider\'s own frame, flipped when the pair is reversed (collision events)', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    const ground = world.createCollider(RAPIER.ColliderDesc.cuboid(5, 0.5, 5).setTranslation(0, -2, 0));
    const rb = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, -0.8, 0));
    const ball = world.createCollider(RAPIER.ColliderDesc.ball(0.5), rb);
    for (let i = 0; i < 60; i++) world.step();

    const seen: boolean[] = [];
    for (const [a, b] of [[ball, ground], [ground, ball]]) {
      world.contactPair(a, b, (m, flipped) => {
        seen.push(flipped);
        expect(m.numContacts()).toBeGreaterThan(0);
        // The manifold's first collider is the ground (created first) either way.
        expect(m.localNormal1().y).toBeCloseTo(1, 4);
        expect(m.localContactPoint1(0)!.y).toBeCloseTo(0.5, 2); // top of the ground, ground frame
        expect(m.localContactPoint2(0)!.y).toBeCloseTo(-0.5, 2); // bottom of the ball, ball frame
      });
    }
    expect(seen).toEqual([true, false]);
    world.free();
  });
});
