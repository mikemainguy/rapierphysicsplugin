import type {
  QueryScope,
  ShapeCastRequest,
  ShapeCastResponse,
  ShapeProximityRequest,
  ShapeProximityResponse,
  PointProximityRequest,
  PointProximityResponse,
} from '@rapierphysicsplugin/shared';
import { queryShapeFromDescriptor, queryShapeCast, queryShapeProximity, queryPointProximity } from '@rapierphysicsplugin/shared';
import type { PhysicsWorldContext } from './pw-types.js';

/*
 * The queries themselves are shared with the local plugin (shared/queries.ts),
 * so both give the same answers: `point` is on the hit body, `normal` is that
 * body's surface normal pointing out of it, and distances are negative when
 * the shape or point is inside the body.
 */

function scopeFor(ctx: PhysicsWorldContext, ignoreBodyId: string | undefined): QueryScope {
  return {
    exclude: ignoreBodyId ? ctx.bodyMap.get(ignoreBodyId) : undefined,
    pending: ctx.pendingColliders.values(),
    isLive: (collider) => ctx.colliderHandleToBodyId.has(collider.handle),
  };
}

export function shapeCast(ctx: PhysicsWorldContext, request: ShapeCastRequest): ShapeCastResponse {
  const { queryId } = request;
  const shape = queryShapeFromDescriptor(ctx.rapier, request.shape);
  const hit = shape && queryShapeCast(
    ctx.rapier, ctx.world, shape, request.startPosition, request.endPosition, request.rotation, scopeFor(ctx, request.ignoreBodyId),
  );
  if (!hit) return { queryId, hit: false };
  return {
    queryId, hit: true,
    hitBodyId: ctx.colliderHandleToBodyId.get(hit.collider.handle),
    fraction: hit.fraction, point: hit.point, normal: hit.normal,
  };
}

export function shapeProximity(ctx: PhysicsWorldContext, request: ShapeProximityRequest): ShapeProximityResponse {
  const { queryId } = request;
  const shape = queryShapeFromDescriptor(ctx.rapier, request.shape);
  const hit = shape && queryShapeProximity(
    ctx.rapier, ctx.world, shape, request.position, request.rotation, request.maxDistance, scopeFor(ctx, request.ignoreBodyId),
  );
  if (!hit) return { queryId, hit: false };
  return {
    queryId, hit: true,
    hitBodyId: ctx.colliderHandleToBodyId.get(hit.collider.handle),
    distance: hit.distance, point: hit.point, normal: hit.normal,
  };
}

export function pointProximity(ctx: PhysicsWorldContext, request: PointProximityRequest): PointProximityResponse {
  const { queryId } = request;
  const hit = queryPointProximity(ctx.rapier, ctx.world, request.position, request.maxDistance, scopeFor(ctx, request.ignoreBodyId));
  if (!hit) return { queryId, hit: false };
  return {
    queryId, hit: true,
    hitBodyId: ctx.colliderHandleToBodyId.get(hit.collider.handle),
    distance: hit.distance, point: hit.point, normal: hit.normal,
  };
}
