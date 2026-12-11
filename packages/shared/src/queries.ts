/**
 * Shape casts and proximity queries against a Rapier world, shared by the
 * local plugin and the server. Results follow Babylon's Havok plugin:
 *
 * - `point` and `normal` describe the hit body: the point on it in world
 *   space, and its surface normal there, pointing out of the body.
 * - `shapePoint` and `shapeNormal` describe the query shape, in the shape's
 *   own space: the point on it, and its normal there, pointing at the body.
 * - Distances are signed: negative when the shape or point is inside the body.
 *
 * Rapier answers world queries from its broad phase, which learns of new
 * colliders only during a step. Each query therefore also measures the
 * colliders in `scope.pending` one by one. World.projectPoint and
 * zero-velocity World.castShape are avoided: the first panics inside WASM when
 * the broad phase is empty, the second never reports a hit. Proximity queries
 * collect candidates with a broad-phase box search and measure each exactly.
 */
import type RAPIER from '@dimforge/rapier3d-compat';
import type { Vec3, Quat } from './types.js';
import { rotate, rotateInverse } from './fluid-geometry.js';
import { shapeBoundingRadius } from './rapier-shapes.js';

export interface QueryScope {
  /** Every collider of this body is ignored. */
  exclude?: RAPIER.RigidBody;
  /** Colliders created since the last step, which the broad phase doesn't know yet. */
  pending?: Iterable<RAPIER.Collider>;
  /** Return false for colliders the query must not see (default: all are seen). */
  isLive?: (collider: RAPIER.Collider) => boolean;
}

export interface ShapeCastHit {
  collider: RAPIER.Collider;
  /** How far along start → end the shape got before touching: 0 at start, 1 at end. */
  fraction: number;
  point: Vec3;
  normal: Vec3;
  shapePoint: Vec3;
  shapeNormal: Vec3;
}

export interface ShapeProximityHit {
  collider: RAPIER.Collider;
  /** Gap between the shape and the body; negative when they overlap. */
  distance: number;
  point: Vec3;
  normal: Vec3;
  shapePoint: Vec3;
  shapeNormal: Vec3;
}

export interface PointProximityHit {
  collider: RAPIER.Collider;
  /** Distance from the point to the body's surface; negative when the point is inside. */
  distance: number;
  /** The closest point on the body's surface. */
  point: Vec3;
  /** The surface normal there, pointing out of the body. */
  normal: Vec3;
}

const MIN_LENGTH = 1e-8;
/** Closer to a surface than this, the direction to it is too imprecise to give its normal. */
const ON_SURFACE = 1e-6;
const IDENTITY: Quat = { x: 0, y: 0, z: 0, w: 1 };
const plain = (v: RAPIER.Vector): Vec3 => ({ x: v.x, y: v.y, z: v.z });

function visible(scope: QueryScope, collider: RAPIER.Collider | null | undefined): collider is RAPIER.Collider {
  if (!collider) return false;
  if (scope.exclude && collider.parent()?.handle === scope.exclude.handle) return false;
  return scope.isLive ? scope.isLive(collider) : true;
}

/** Colliders whose bounding box comes within `reach` of `center`, plus the pending ones. */
function candidates(rapier: typeof RAPIER, world: RAPIER.World, center: Vec3, reach: number, scope: QueryScope): RAPIER.Collider[] {
  const found = new Map<number, RAPIER.Collider>();
  world.collidersWithAabbIntersectingAabb(center, new rapier.Vector3(reach, reach, reach), (collider) => {
    if (visible(scope, collider)) found.set(collider.handle, collider);
    return true;
  });
  for (const collider of scope.pending ?? []) {
    if (visible(scope, collider)) found.set(collider.handle, collider);
  }
  return [...found.values()];
}

/** The outward normal of a collider at a point on its surface: measured with a tiny ball resting there. */
function surfaceNormal(rapier: typeof RAPIER, collider: RAPIER.Collider, at: Vec3): Vec3 {
  const contact = collider.contactShape(new rapier.Ball(1e-4), at, IDENTITY, 1e-2);
  return contact ? plain(contact.normal1) : { x: 0, y: 1, z: 0 };
}

/** The first body a shape touches when swept from `start` to `end` without turning. */
export function queryShapeCast(
  rapier: typeof RAPIER, world: RAPIER.World, shape: RAPIER.Shape,
  start: Vec3, end: Vec3, rotation: Quat, scope: QueryScope = {},
): ShapeCastHit | null {
  const dx = end.x - start.x, dy = end.y - start.y, dz = end.z - start.z;
  const length = Math.hypot(dx, dy, dz);
  if (!(length > MIN_LENGTH)) return null;
  const direction = new rapier.Vector3(dx / length, dy / length, dz / length);
  const live = scope.isLive;

  let best: (Omit<ShapeCastHit, 'fraction'> & { toi: number }) | null = null;
  const hit = world.castShape(
    start, rotation, direction, shape, 0, length, true,
    undefined, undefined, undefined, scope.exclude, live ? (collider) => live(collider) : undefined,
  );
  if (hit) {
    // World.castShape reports the collider's side in world space and the shape's side in the shape's space.
    best = {
      collider: hit.collider, toi: hit.time_of_impact,
      point: plain(hit.witness1), normal: plain(hit.normal1),
      shapePoint: plain(hit.witness2), shapeNormal: plain(hit.normal2),
    };
  }
  const zero = new rapier.Vector3(0, 0, 0);
  for (const collider of scope.pending ?? []) {
    if (!visible(scope, collider)) continue;
    const h = collider.castShape(zero, shape, start, rotation, direction, 0, length, true);
    if (!h || (best && h.time_of_impact >= best.toi)) continue;
    // Collider.castShape reports both sides in their own spaces: bring the collider's side to the world.
    const q = collider.rotation(), t = collider.translation();
    const local = rotate(q, plain(h.witness1));
    best = {
      collider, toi: h.time_of_impact,
      point: { x: t.x + local.x, y: t.y + local.y, z: t.z + local.z }, normal: rotate(q, plain(h.normal1)),
      shapePoint: plain(h.witness2), shapeNormal: plain(h.normal2),
    };
  }
  if (!best) return null;
  const { toi, ...sides } = best;
  return { ...sides, fraction: toi / length };
}

/** The closest body within `maxDistance` of a shape placed at a pose. */
export function queryShapeProximity(
  rapier: typeof RAPIER, world: RAPIER.World, shape: RAPIER.Shape,
  position: Vec3, rotation: Quat, maxDistance: number, scope: QueryScope = {},
): ShapeProximityHit | null {
  if (!(maxDistance >= 0)) return null;
  let best: { collider: RAPIER.Collider; contact: RAPIER.ShapeContact } | null = null;
  for (const collider of candidates(rapier, world, position, shapeBoundingRadius(shape) + maxDistance, scope)) {
    const contact = collider.contactShape(shape, position, rotation, maxDistance);
    if (contact && contact.distance <= maxDistance && (!best || contact.distance < best.contact.distance)) {
      best = { collider, contact };
    }
  }
  if (!best) return null;
  // The collider is shape 1 of the contact and the query shape is shape 2, both in world space.
  const { point1, normal1, point2, normal2, distance } = best.contact;
  return {
    collider: best.collider,
    distance,
    point: plain(point1),
    normal: plain(normal1),
    shapePoint: rotateInverse(rotation, { x: point2.x - position.x, y: point2.y - position.y, z: point2.z - position.z }),
    shapeNormal: rotateInverse(rotation, plain(normal2)),
  };
}

/** The closest body within `maxDistance` of a point. A body the point is inside always counts. */
export function queryPointProximity(
  rapier: typeof RAPIER, world: RAPIER.World, position: Vec3, maxDistance: number, scope: QueryScope = {},
): PointProximityHit | null {
  if (!(maxDistance >= 0)) return null;
  let best: PointProximityHit | null = null;
  for (const collider of candidates(rapier, world, position, maxDistance, scope)) {
    // Not solid: a point inside is projected to the surface, as Havok reports it.
    const projection = collider.projectPoint(position, false);
    if (!projection) continue;
    const dx = position.x - projection.point.x, dy = position.y - projection.point.y, dz = position.z - projection.point.z;
    const gap = Math.hypot(dx, dy, dz);
    const distance = projection.isInside ? -gap : gap;
    if (distance > maxDistance || (best && distance >= best.distance)) continue;
    // From the surface toward the point when outside, the other way when inside: outward either way.
    const sign = projection.isInside ? -1 : 1;
    best = {
      collider,
      distance,
      point: plain(projection.point),
      normal: gap > ON_SURFACE ? { x: sign * dx / gap, y: sign * dy / gap, z: sign * dz / gap } : surfaceNormal(rapier, collider, position),
    };
  }
  return best;
}
