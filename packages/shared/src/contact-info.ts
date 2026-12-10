import type RAPIER from '@dimforge/rapier3d-compat';
import type { Vec3 } from './types.js';

/**
 * One contact between two colliders, seen from collider A, in world space and
 * in the shape Babylon's Havok plugin reports collision events:
 * - `point` lies on A,
 * - `normal` points from A toward B,
 * - `distance` is the signed separation along `normal` (negative when penetrating),
 * - `impulse` is the total impulse between the two colliders this step.
 * The matching point on B is `point + normal * distance`.
 */
export interface ContactInfo {
  point: Vec3;
  normal: Vec3;
  distance: number;
  impulse: number;
}

function rotate(q: RAPIER.Rotation, v: Vec3): Vec3 {
  // v' = v + 2w(u × v) + 2u × (u × v), with u = (q.x, q.y, q.z)
  const cx = q.y * v.z - q.z * v.y;
  const cy = q.z * v.x - q.x * v.z;
  const cz = q.x * v.y - q.y * v.x;
  return {
    x: v.x + 2 * (q.w * cx + q.y * cz - q.z * cy),
    y: v.y + 2 * (q.w * cy + q.z * cx - q.x * cz),
    z: v.z + 2 * (q.w * cz + q.x * cy - q.y * cx),
  };
}

function toWorld(collider: RAPIER.Collider, local: Vec3): Vec3 {
  const t = collider.translation();
  const r = rotate(collider.rotation(), local);
  return { x: t.x + r.x, y: t.y + r.y, z: t.z + r.z };
}

/**
 * The deepest contact point between two colliders, seen from `a`, or null when
 * they have no contact points. Impulses are summed over every contact point.
 */
export function contactInfo(world: RAPIER.World, a: RAPIER.Collider, b: RAPIER.Collider): ContactInfo | null {
  let best: ContactInfo | null = null;
  let impulse = 0;

  world.contactPair(a, b, (manifold, flipped) => {
    const count = manifold.numContacts();
    if (count === 0) return;
    // The manifold is expressed from its own first collider: `b` when flipped.
    const first = flipped ? b : a;
    const n = rotate(first.rotation(), manifold.localNormal1());
    const normal = flipped ? { x: -n.x, y: -n.y, z: -n.z } : n;

    for (let i = 0; i < count; i++) {
      impulse += manifold.contactImpulse(i) ?? 0;
      const localA = flipped ? manifold.localContactPoint2(i) : manifold.localContactPoint1(i);
      const localB = flipped ? manifold.localContactPoint1(i) : manifold.localContactPoint2(i);
      if (!localA || !localB) continue;
      const point = toWorld(a, localA);
      const pointB = toWorld(b, localB);
      // Measured from the points, as Havok does: Rapier's contactDist() can be
      // stale (seen on resting contacts after the step that created them).
      const distance = (pointB.x - point.x) * normal.x + (pointB.y - point.y) * normal.y + (pointB.z - point.z) * normal.z;
      if (best && distance >= best.distance) continue;
      best = { point, normal, distance, impulse: 0 };
    }
  });

  if (best) (best as ContactInfo).impulse = impulse;
  return best;
}

/**
 * Orders a colliding pair the way Havok reports it: a body that can move comes
 * before a fixed one; otherwise the earlier-created collider (lower handle) is first.
 */
export function orderColliders(c1: RAPIER.Collider, c2: RAPIER.Collider): [RAPIER.Collider, RAPIER.Collider] {
  const fixed1 = c1.parent()?.isFixed() ?? true;
  const fixed2 = c2.parent()?.isFixed() ?? true;
  if (fixed1 !== fixed2) return fixed1 ? [c2, c1] : [c1, c2];
  return c1.handle <= c2.handle ? [c1, c2] : [c2, c1];
}
