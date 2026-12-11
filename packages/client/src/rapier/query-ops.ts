import type RAPIER from '@dimforge/rapier3d-compat';
import { Vector3, PhysicsRaycastResult } from '@babylonjs/core';
import type { PhysicsBody, PhysicsShape, IRaycastQuery } from '@babylonjs/core';
import type { IPhysicsShapeCastQuery } from '@babylonjs/core/Physics/physicsShapeCastQuery';
import type { IPhysicsShapeProximityCastQuery } from '@babylonjs/core/Physics/physicsShapeProximityCastQuery';
import type { IPhysicsPointProximityQuery } from '@babylonjs/core/Physics/physicsPointProximityQuery';
import type { ShapeCastResult } from '@babylonjs/core/Physics/shapeCastResult';
import type { ProximityCastResult } from '@babylonjs/core/Physics/proximityCastResult';
import type {
  Vec3, Quat, ShapeDescriptor, QueryScope,
  ShapeCastResponse, ShapeProximityResponse, PointProximityResponse,
} from '@rapierphysicsplugin/shared';
import {
  isQueryShape, queryShapeFromDescriptor, queryShapeCast, queryShapeProximity, queryPointProximity, rotate,
} from '@rapierphysicsplugin/shared';
import type { RapierPluginState } from './types.js';
import { instanceIndexOf } from './body-ops.js';
import { multiplyQuat } from './shape-resolve.js';

function findBodyForColliderHandle(state: RapierPluginState, handle: number): { body: PhysicsBody; shape: PhysicsShape } | null {
  const body = state.colliderHandleToBody.get(handle);
  if (!body) return null;
  const shape = state.bodyToShape.get(body);
  if (!shape) return null;
  return { body, shape };
}

/**
 * Raycast with Havok's semantics: each result gets the hit point, normal,
 * distance from `from`, triangle index (mesh shapes), and the hit body, body
 * index (thin instances) and shape. With an array of results, hits are sorted
 * nearest first and fill the array; an empty array gets one result per hit.
 * `query.ignoreBody` excludes every collider of that body (all instances).
 * Bodies added since the last step are found, as in Havok.
 */
export function raycast(state: RapierPluginState, from: Vector3, to: Vector3, result: PhysicsRaycastResult | Array<PhysicsRaycastResult>, query?: IRaycastQuery): void {
  const results = Array.isArray(result) ? result : [result];
  for (const r of results) r.reset(from, to);

  const dir = to.subtract(from);
  const maxToi = dir.length();
  if (maxToi === 0) return;
  const normalizedDir = dir.normalize();

  const ray = new state.rapier.Ray(
    new state.rapier.Vector3(from.x, from.y, from.z),
    new state.rapier.Vector3(normalizedDir.x, normalizedDir.y, normalizedDir.z)
  );

  let filterFlags: number | undefined;
  let filterGroups: number | undefined;
  if (query?.shouldHitTriggers === false) {
    filterFlags = state.rapier.QueryFilterFlags.EXCLUDE_SENSORS;
  }
  if (query && (query.membership !== undefined || query.collideWith !== undefined)) {
    const membership = query.membership ?? 0xFFFF;
    const collideWith = query.collideWith ?? 0xFFFF;
    filterGroups = ((membership & 0xFFFF) << 16) | (collideWith & 0xFFFF);
  }
  const ignoreBody = query?.ignoreBody;
  const predicate = ignoreBody
    ? (col: RAPIER.Collider) => state.colliderHandleToBody.get(col.handle) !== ignoreBody
    : undefined;

  type Hit = { collider: RAPIER.Collider; toi: number; normal: RAPIER.Vector; featureType: number; featureId: number | undefined };
  const hits: Hit[] = [];

  const all = Array.isArray(result) && results.length !== 1;
  if (all) {
    state.world.intersectionsWithRay(ray, maxToi, true, (hit) => {
      hits.push({ collider: hit.collider, toi: hit.timeOfImpact, normal: hit.normal, featureType: hit.featureType, featureId: hit.featureId });
      return true;
    }, filterFlags, filterGroups, undefined, undefined, predicate);
  } else {
    const hit = state.world.castRayAndGetNormal(ray, maxToi, true, filterFlags, filterGroups, undefined, undefined, predicate);
    if (hit) hits.push({ collider: hit.collider, toi: hit.timeOfImpact, normal: hit.normal, featureType: hit.featureType, featureId: hit.featureId });
  }

  // Rapier's world only learns of new colliders during a step, so cast at each
  // collider added since the last one directly, with the same filters. Havok
  // finds a body as soon as it exists.
  const found = new Set(hits.map((hit) => hit.collider.handle));
  for (const collider of state.pendingColliders.values()) {
    if (found.has(collider.handle)) continue;
    if (predicate && !predicate(collider)) continue;
    if (filterFlags !== undefined && collider.isSensor()) continue;
    if (filterGroups !== undefined && !groupsInteract(filterGroups, collider.collisionGroups())) continue;
    const hit = collider.castRayAndGetNormal(ray, maxToi, true);
    if (hit) hits.push({ collider, toi: hit.timeOfImpact, normal: hit.normal, featureType: hit.featureType, featureId: hit.featureId });
  }
  hits.sort((x, y) => x.toi - y.toi);

  if (all && results.length === 0) {
    for (let i = 0; i < hits.length; i++) {
      const r = new PhysicsRaycastResult();
      r.reset(from, to);
      result.push(r);
    }
  }

  for (let i = 0; i < Math.min(hits.length, results.length); i++) {
    const hit = hits[i];
    const r = results[i];
    const point = ray.pointAt(hit.toi);
    r.setHitData(
      new Vector3(hit.normal.x, hit.normal.y, hit.normal.z),
      new Vector3(point.x, point.y, point.z),
      meshTriangleIndex(state, hit.collider, hit.featureType, hit.featureId),
    );
    r.setHitDistance(hit.toi);
    const info = findBodyForColliderHandle(state, hit.collider.handle);
    if (info) {
      r.body = info.body;
      r.shape = info.shape;
      r.bodyIndex = instanceIndexOf(state, info.body, hit.collider);
    }
  }
}

/** Rapier's test for two packed interaction groups (memberships in the high 16 bits, filter in the low). */
function groupsInteract(a: number, b: number): boolean {
  return ((a >>> 16) & b & 0xffff) !== 0 && ((b >>> 16) & a & 0xffff) !== 0;
}

/**
 * Triangle index for a ray hit on a mesh shape, as in the Babylon mesh's index
 * buffer. Rapier numbers the back side of triangle i as i + triangleCount
 * (Babylon's winding often presents the back side to Rapier), so wrap it.
 */
function meshTriangleIndex(state: RapierPluginState, collider: RAPIER.Collider, featureType: number, featureId: number | undefined): number | undefined {
  if (collider.shapeType() !== state.rapier.ShapeType.TriMesh) return undefined;
  if (featureType !== state.rapier.FeatureType.Face || featureId === undefined) return undefined;
  const triangleCount = (collider.indices()?.length ?? 0) / 3;
  return triangleCount > 0 ? featureId % triangleCount : undefined;
}

/*
 * Shape and proximity queries. The measuring is shared with the server
 * (shared/queries.ts) and follows Babylon's Havok plugin:
 * - the hit result gets the point on the hit body in world space and that
 *   body's surface normal, pointing out of it;
 * - the input result gets the point on the query shape and its normal there
 *   (pointing at the body), both in the query shape's own space;
 * - distances are negative when the shape or point is inside the body;
 * - triggers are hit only when the query says shouldHitTriggers: true;
 * - bodies added since the last step are found.
 */

const toV3 = (v: Vec3) => new Vector3(v.x, v.y, v.z);

function scopeFor(state: RapierPluginState, ignore: RAPIER.RigidBody | null | undefined, hitTriggers: boolean): QueryScope {
  return {
    exclude: ignore ?? undefined,
    pending: state.pendingColliders.values(),
    isLive: (collider) => state.colliderHandleToBody.has(collider.handle) && (hitTriggers || !collider.isSensor()),
  };
}

interface PosedShape {
  shape: RAPIER.Shape;
  /** Where the Babylon shape puts its primitive (e.g. a sphere's centre), in the shape's space. */
  offset: Vec3;
  turn: Quat;
}

/** The Rapier shape of a Babylon shape, with its own offset; null for meshes, heightfields and containers. */
function posedShape(state: RapierPluginState, shape: PhysicsShape): PosedShape | null {
  const desc = state.shapeToColliderDesc.get(shape);
  if (!desc || state.compoundChildren.has(shape) || !isQueryShape(state.rapier, desc.shape)) return null;
  return { shape: desc.shape, offset: desc.translation, turn: desc.rotation };
}

/** World pose of the primitive when the Babylon shape is at `position` and `rotation`. */
function primitivePose(posed: PosedShape, position: Vec3, rotation: Quat): { position: Vec3; rotation: Quat } {
  const o = rotate(rotation, posed.offset);
  return { position: { x: position.x + o.x, y: position.y + o.y, z: position.z + o.z }, rotation: multiplyQuat(rotation, posed.turn) };
}

/** A point and a normal on the primitive, taken to the Babylon shape's space. */
function toShapeSpace(posed: PosedShape, point: Vec3, normal: Vec3): { point: Vector3; normal: Vector3 } {
  const p = rotate(posed.turn, point);
  return { point: new Vector3(p.x + posed.offset.x, p.y + posed.offset.y, p.z + posed.offset.z), normal: toV3(rotate(posed.turn, normal)) };
}

function setHitBody(state: RapierPluginState, result: ShapeCastResult | ProximityCastResult, collider: RAPIER.Collider): void {
  const info = findBodyForColliderHandle(state, collider.handle);
  if (!info) return;
  result.body = info.body;
  result.shape = info.shape;
  result.bodyIndex = instanceIndexOf(state, info.body, collider);
}

export function shapeCast(state: RapierPluginState, query: IPhysicsShapeCastQuery, inputShapeResult: ShapeCastResult, hitShapeResult: ShapeCastResult): void {
  const posed = posedShape(state, query.shape);
  if (!posed) return;
  const start = primitivePose(posed, query.startPosition, query.rotation);
  const move = query.endPosition.subtract(query.startPosition);
  const end = { x: start.position.x + move.x, y: start.position.y + move.y, z: start.position.z + move.z };
  const ignore = query.ignoreBody ? state.bodyToRigidBody.get(query.ignoreBody) : undefined;
  const hit = queryShapeCast(state.rapier, state.world, posed.shape, start.position, end, start.rotation, scopeFor(state, ignore, query.shouldHitTriggers === true));
  if (!hit) return;

  const onShape = toShapeSpace(posed, hit.shapePoint, hit.shapeNormal);
  inputShapeResult.setHitData(onShape.normal, onShape.point);
  inputShapeResult.setHitFraction(hit.fraction);
  hitShapeResult.setHitData(toV3(hit.normal), toV3(hit.point));
  hitShapeResult.setHitFraction(hit.fraction);
  setHitBody(state, hitShapeResult, hit.collider);
}

export function shapeProximity(state: RapierPluginState, query: IPhysicsShapeProximityCastQuery, inputShapeResult: ProximityCastResult, hitShapeResult: ProximityCastResult): void {
  const posed = posedShape(state, query.shape);
  if (!posed) return;
  const pose = primitivePose(posed, query.position, query.rotation);
  const ignore = query.ignoreBody ? state.bodyToRigidBody.get(query.ignoreBody) : undefined;
  const hit = queryShapeProximity(state.rapier, state.world, posed.shape, pose.position, pose.rotation, query.maxDistance, scopeFor(state, ignore, query.shouldHitTriggers === true));
  if (!hit) return;

  const onShape = toShapeSpace(posed, hit.shapePoint, hit.shapeNormal);
  inputShapeResult.setHitData(onShape.normal, onShape.point);
  inputShapeResult.setHitDistance(hit.distance);
  hitShapeResult.setHitData(toV3(hit.normal), toV3(hit.point));
  hitShapeResult.setHitDistance(hit.distance);
  setHitBody(state, hitShapeResult, hit.collider);
}

export function pointProximity(state: RapierPluginState, query: IPhysicsPointProximityQuery, result: ProximityCastResult): void {
  const ignore = query.ignoreBody ? state.bodyToRigidBody.get(query.ignoreBody) : undefined;
  const hit = queryPointProximity(state.rapier, state.world, query.position, query.maxDistance, scopeFor(state, ignore, query.shouldHitTriggers === true));
  if (!hit) return;
  result.setHitData(toV3(hit.normal), toV3(hit.point));
  result.setHitDistance(hit.distance);
  setHitBody(state, result, hit.collider);
}

// --- The same queries by shape descriptor, as the server answers them ---

function descriptorScope(state: RapierPluginState, ignoreBodyId: string | undefined): QueryScope {
  const ignoreBody = ignoreBodyId ? state.bodyIdToPhysicsBody.get(ignoreBodyId) : undefined;
  // Like the server, these see triggers.
  return scopeFor(state, ignoreBody ? state.bodyToRigidBody.get(ignoreBody) : undefined, true);
}

function hitBodyOf(state: RapierPluginState, collider: RAPIER.Collider): { hitBodyId?: string; hitBody?: PhysicsBody } {
  const hitBody = state.colliderHandleToBody.get(collider.handle);
  return { hitBodyId: hitBody ? state.bodyToId.get(hitBody) : undefined, hitBody };
}

export function shapeCastLocal(
  state: RapierPluginState, shape: ShapeDescriptor, startPosition: Vec3, endPosition: Vec3, rotation: Quat, ignoreBodyId?: string,
): ShapeCastResponse & { hitBody?: PhysicsBody } {
  const rapierShape = queryShapeFromDescriptor(state.rapier, shape);
  const hit = rapierShape && queryShapeCast(state.rapier, state.world, rapierShape, startPosition, endPosition, rotation, descriptorScope(state, ignoreBodyId));
  if (!hit) return { queryId: 0, hit: false };
  return { queryId: 0, hit: true, ...hitBodyOf(state, hit.collider), fraction: hit.fraction, point: hit.point, normal: hit.normal };
}

export function shapeProximityLocal(
  state: RapierPluginState, shape: ShapeDescriptor, position: Vec3, rotation: Quat, maxDistance: number, ignoreBodyId?: string,
): ShapeProximityResponse & { hitBody?: PhysicsBody } {
  const rapierShape = queryShapeFromDescriptor(state.rapier, shape);
  const hit = rapierShape && queryShapeProximity(state.rapier, state.world, rapierShape, position, rotation, maxDistance, descriptorScope(state, ignoreBodyId));
  if (!hit) return { queryId: 0, hit: false };
  return { queryId: 0, hit: true, ...hitBodyOf(state, hit.collider), distance: hit.distance, point: hit.point, normal: hit.normal };
}

export function pointProximityLocal(
  state: RapierPluginState, position: Vec3, maxDistance: number, ignoreBodyId?: string,
): PointProximityResponse & { hitBody?: PhysicsBody } {
  const hit = queryPointProximity(state.rapier, state.world, position, maxDistance, descriptorScope(state, ignoreBodyId));
  if (!hit) return { queryId: 0, hit: false };
  return { queryId: 0, hit: true, ...hitBodyOf(state, hit.collider), distance: hit.distance, point: hit.point, normal: hit.normal };
}
