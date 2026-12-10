import type {
  ShapeCastRequest,
  ShapeCastResponse,
  ShapeProximityRequest,
  ShapeProximityResponse,
  PointProximityRequest,
  PointProximityResponse,
} from '@rapierphysicsplugin/shared';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { PhysicsWorldContext } from './pw-types.js';
import { createShapeFromDescriptor, shapeBoundingRadius } from './pw-shape-utils.js';

/*
 * Rapier answers world queries from its broad phase, which only takes in new
 * colliders during a step. Each query below therefore also checks colliders
 * added since the last step (ctx.pendingColliders) one by one, and keeps
 * whichever hit is closer. That set is empty on most ticks.
 */

function pendingCandidates(ctx: PhysicsWorldContext, ignoreRb: RAPIER.RigidBody | undefined): RAPIER.Collider[] {
  if (ctx.pendingColliders.size === 0) return [];
  const out: RAPIER.Collider[] = [];
  for (const col of ctx.pendingColliders.values()) {
    if (ignoreRb && col.parent()?.handle === ignoreRb.handle) continue;
    out.push(col);
  }
  return out;
}

/** Closest shape-cast hit among pending colliders, in the same terms as World.castShape. */
function castAgainstPending(
  ctx: PhysicsWorldContext,
  ignoreRb: RAPIER.RigidBody | undefined,
  shape: RAPIER.Shape,
  position: RAPIER.Vector,
  rotation: RAPIER.Rotation,
  direction: RAPIER.Vector,
  targetDistance: number,
  maxToi: number,
): { collider: RAPIER.Collider; time_of_impact: number; witness: RAPIER.Vector; normal: RAPIER.Vector } | null {
  const zero = new ctx.rapier.Vector3(0, 0, 0);
  let best: ReturnType<typeof castAgainstPending> = null;
  for (const col of pendingCandidates(ctx, ignoreRb)) {
    // The collider is shape 1 here, so the query shape's witness/normal are witness2/normal2.
    const hit = col.castShape(zero, shape, position, rotation, direction, targetDistance, maxToi, true);
    if (hit && (!best || hit.time_of_impact < best.time_of_impact)) {
      best = { collider: col, time_of_impact: hit.time_of_impact, witness: hit.witness2, normal: hit.normal2 };
    }
  }
  return best;
}

export function shapeCast(ctx: PhysicsWorldContext, request: ShapeCastRequest): ShapeCastResponse {
  const shape = createShapeFromDescriptor(ctx.rapier, request.shape);
  if (!shape) {
    return { queryId: request.queryId, hit: false };
  }

  const startPos = new ctx.rapier.Vector3(request.startPosition.x, request.startPosition.y, request.startPosition.z);
  const rotation = new ctx.rapier.Quaternion(request.rotation.x, request.rotation.y, request.rotation.z, request.rotation.w);

  const dx = request.endPosition.x - request.startPosition.x;
  const dy = request.endPosition.y - request.startPosition.y;
  const dz = request.endPosition.z - request.startPosition.z;
  const maxToi = Math.sqrt(dx * dx + dy * dy + dz * dz);

  if (maxToi < 1e-8) {
    return { queryId: request.queryId, hit: false };
  }

  const direction = new ctx.rapier.Vector3(dx / maxToi, dy / maxToi, dz / maxToi);

  const ignoreRb = request.ignoreBodyId ? ctx.bodyMap.get(request.ignoreBodyId) : undefined;
  const worldHit = ctx.world.castShape(
    startPos, rotation, direction, shape, 0, maxToi, true,
    undefined, undefined, undefined, ignoreRb, undefined,
  );
  const pendingHit = castAgainstPending(ctx, ignoreRb, shape, startPos, rotation, direction, 0, maxToi);
  const result = pendingHit && (!worldHit || pendingHit.time_of_impact < worldHit.time_of_impact)
    ? { collider: pendingHit.collider, time_of_impact: pendingHit.time_of_impact, witness1: pendingHit.witness, normal1: pendingHit.normal }
    : worldHit;

  if (result) {
    const hitBodyId = ctx.colliderHandleToBodyId.get(result.collider.handle);
    const hitPoint = {
      x: request.startPosition.x + dx * (result.time_of_impact / maxToi),
      y: request.startPosition.y + dy * (result.time_of_impact / maxToi),
      z: request.startPosition.z + dz * (result.time_of_impact / maxToi),
    };
    const witness1 = result.witness1;
    const normal1 = result.normal1;
    return {
      queryId: request.queryId,
      hit: true,
      hitBodyId,
      fraction: result.time_of_impact / maxToi,
      point: witness1 ? { x: witness1.x, y: witness1.y, z: witness1.z } : hitPoint,
      normal: normal1 ? { x: normal1.x, y: normal1.y, z: normal1.z } : undefined,
    };
  }

  return { queryId: request.queryId, hit: false };
}

/**
 * Closest body within maxDistance of a shape placed at a pose.
 *
 * Candidates come from a broad-phase AABB search around the shape (grown by
 * maxDistance) plus colliders added since the last step; each candidate is then
 * measured exactly with Collider.contactShape. Overlapping shapes report
 * distance 0. `point` is the closest point on the hit body; `normal` points from
 * the query shape toward it.
 */
export function shapeProximity(ctx: PhysicsWorldContext, request: ShapeProximityRequest): ShapeProximityResponse {
  const shape = createShapeFromDescriptor(ctx.rapier, request.shape);
  if (!shape || !(request.maxDistance >= 0)) {
    return { queryId: request.queryId, hit: false };
  }

  const position = new ctx.rapier.Vector3(request.position.x, request.position.y, request.position.z);
  const rotation = new ctx.rapier.Quaternion(request.rotation.x, request.rotation.y, request.rotation.z, request.rotation.w);
  const ignoreRb = request.ignoreBodyId ? ctx.bodyMap.get(request.ignoreBodyId) : undefined;

  const reach = shapeBoundingRadius(request.shape) + request.maxDistance;
  const candidates = new Map<number, RAPIER.Collider>();
  ctx.world.collidersWithAabbIntersectingAabb(position, new ctx.rapier.Vector3(reach, reach, reach), (col) => {
    candidates.set(col.handle, col);
    return true;
  });
  for (const col of pendingCandidates(ctx, ignoreRb)) candidates.set(col.handle, col);

  let best: { collider: RAPIER.Collider; contact: RAPIER.ShapeContact } | null = null;
  for (const col of candidates.values()) {
    if (ignoreRb && col.parent()?.handle === ignoreRb.handle) continue;
    if (!ctx.colliderHandleToBodyId.has(col.handle)) continue; // removed since the last step
    const contact = col.contactShape(shape, position, rotation, request.maxDistance);
    if (contact && contact.distance <= request.maxDistance && (!best || contact.distance < best.contact.distance)) {
      best = { collider: col, contact };
    }
  }

  if (!best) {
    return { queryId: request.queryId, hit: false };
  }
  const { point1, normal2, distance } = best.contact;
  return {
    queryId: request.queryId,
    hit: true,
    hitBodyId: ctx.colliderHandleToBodyId.get(best.collider.handle),
    distance: Math.max(0, distance),
    point: { x: point1.x, y: point1.y, z: point1.z },
    normal: { x: normal2.x, y: normal2.y, z: normal2.z },
  };
}

export function pointProximity(ctx: PhysicsWorldContext, request: PointProximityRequest): PointProximityResponse {
  const point = new ctx.rapier.Vector3(request.position.x, request.position.y, request.position.z);
  const ignoreRb = request.ignoreBodyId ? ctx.bodyMap.get(request.ignoreBodyId) : undefined;

  const dist2 = (p: RAPIER.Vector) =>
    (p.x - point.x) ** 2 + (p.y - point.y) ** 2 + (p.z - point.z) ** 2;
  let result: { collider: RAPIER.Collider; point: RAPIER.Vector } | null = null;
  const consider = (col: RAPIER.Collider) => {
    const proj = col.projectPoint(point, true);
    if (proj && (!result || dist2(proj.point) < dist2(result.point))) {
      result = { collider: col, point: proj.point };
    }
  };

  // World.projectPoint panics inside WASM when the broad phase is empty, and
  // returns removed colliders until the next step. In those cases check every
  // live collider directly; otherwise use the broad phase plus new colliders.
  if (ctx.steppedColliderCount > 0 && !ctx.removedSinceStep) {
    result = ctx.world.projectPoint(point, true, undefined, undefined, undefined, ignoreRb, undefined);
    for (const col of pendingCandidates(ctx, ignoreRb)) consider(col);
  } else {
    for (const [bodyId, colliders] of ctx.colliderMap) {
      if (ignoreRb && ctx.bodyMap.get(bodyId) === ignoreRb) continue;
      for (const col of colliders) consider(col);
    }
  }

  const found = result as { collider: RAPIER.Collider; point: RAPIER.Vector } | null;
  if (found) {
    const hitBodyId = ctx.colliderHandleToBodyId.get(found.collider.handle);
    const projected = found.point;
    const dx = projected.x - request.position.x;
    const dy = projected.y - request.position.y;
    const dz = projected.z - request.position.z;
    const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);

    if (distance <= request.maxDistance) {
      const normal = distance > 1e-8
        ? { x: dx / distance, y: dy / distance, z: dz / distance }
        : { x: 0, y: 1, z: 0 };
      return {
        queryId: request.queryId,
        hit: true,
        hitBodyId,
        distance,
        point: { x: projected.x, y: projected.y, z: projected.z },
        normal,
      };
    }
  }

  return { queryId: request.queryId, hit: false };
}
