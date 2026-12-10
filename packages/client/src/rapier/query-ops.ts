import type RAPIER from '@dimforge/rapier3d-compat';
import {
  Vector3,
  PhysicsShapeType,
} from '@babylonjs/core';
import { PhysicsRaycastResult } from '@babylonjs/core';
import type {
  PhysicsBody,
  PhysicsShape,
  IRaycastQuery,
} from '@babylonjs/core';
import type { IPhysicsShapeCastQuery } from '@babylonjs/core/Physics/physicsShapeCastQuery';
import type { IPhysicsShapeProximityCastQuery } from '@babylonjs/core/Physics/physicsShapeProximityCastQuery';
import type { IPhysicsPointProximityQuery } from '@babylonjs/core/Physics/physicsPointProximityQuery';
import { ShapeCastResult } from '@babylonjs/core/Physics/shapeCastResult';
import { ProximityCastResult } from '@babylonjs/core/Physics/proximityCastResult';
import type {
  Vec3,
  Quat,
  ShapeDescriptor,
  ShapeCastResponse,
  ShapeProximityResponse,
  PointProximityResponse,
  BoxShapeParams,
  SphereShapeParams,
  CapsuleShapeParams,
  CylinderShapeParams,
  ConvexHullShapeParams,
} from '@rapierphysicsplugin/shared';
import type { RapierPluginState } from './types.js';

function createRapierShape(state: RapierPluginState, shape: PhysicsShape): RAPIER.Shape | null {
  const type = state.shapeTypeMap.get(shape);
  const desc = state.shapeToColliderDesc.get(shape);
  if (type === undefined || !desc) return null;

  switch (type) {
    case PhysicsShapeType.BOX: {
      const he = (desc as any).halfExtents;
      if (he) return new state.rapier.Cuboid(he.x, he.y, he.z);
      return null;
    }
    case PhysicsShapeType.SPHERE: {
      const r = (desc as any).radius;
      if (r !== undefined) return new state.rapier.Ball(r);
      return null;
    }
    case PhysicsShapeType.CAPSULE: {
      const r = (desc as any).radius;
      const hh = (desc as any).halfHeight;
      if (r !== undefined && hh !== undefined) return new state.rapier.Capsule(hh, r);
      return null;
    }
    case PhysicsShapeType.CYLINDER: {
      const r = (desc as any).radius;
      const hh = (desc as any).halfHeight;
      if (r !== undefined && hh !== undefined) return new state.rapier.Cylinder(hh, r);
      return null;
    }
    case PhysicsShapeType.CONVEX_HULL: {
      const raw = state.shapeRawData.get(shape);
      if (raw?.vertices) {
        return new state.rapier.ConvexPolyhedron(raw.vertices, null);
      }
      return null;
    }
    case PhysicsShapeType.MESH:
      // Rapier does not support trimeshes as query shapes
      return null;
    case PhysicsShapeType.HEIGHTFIELD:
      // Rapier does not support heightfields as query shapes
      return null;
    default:
      return null;
  }
}

function findBodyForColliderHandle(state: RapierPluginState, handle: number): { body: PhysicsBody; shape: PhysicsShape } | null {
  const body = state.colliderHandleToBody.get(handle);
  if (!body) return null;
  const shape = state.bodyToShape.get(body);
  if (!shape) return null;
  return { body, shape };
}

/*
 * Proximity queries avoid World.projectPoint and zero-velocity World.castShape:
 * projectPoint panics inside WASM when the broad phase is empty (before the first
 * step, or after the last body is removed) and leaves the world unusable, and a
 * zero-velocity castShape never reports a hit. Instead, candidates come from a
 * broad-phase AABB search (safe in those cases) and each is measured exactly.
 */

/** Radius of a sphere around the shape's origin that contains it in any rotation. */
function shapeBoundingRadius(shape: RAPIER.Shape): number {
  const s = shape as unknown as { halfExtents?: RAPIER.Vector; radius?: number; halfHeight?: number; vertices?: Float32Array };
  if (s.halfExtents) return Math.hypot(s.halfExtents.x, s.halfExtents.y, s.halfExtents.z);
  if (s.vertices) {
    let max2 = 0;
    for (let i = 0; i + 2 < s.vertices.length; i += 3) {
      max2 = Math.max(max2, s.vertices[i] ** 2 + s.vertices[i + 1] ** 2 + s.vertices[i + 2] ** 2);
    }
    return Math.sqrt(max2);
  }
  if (s.halfHeight !== undefined && s.radius !== undefined) return s.halfHeight + s.radius;
  return s.radius ?? 0;
}

function collidersNear(state: RapierPluginState, center: RAPIER.Vector, reach: number, excludeRb?: RAPIER.RigidBody): RAPIER.Collider[] {
  const out: RAPIER.Collider[] = [];
  state.world.collidersWithAabbIntersectingAabb(center, new state.rapier.Vector3(reach, reach, reach), (col) => {
    if (!excludeRb || col.parent()?.handle !== excludeRb.handle) out.push(col);
    return true;
  });
  return out;
}

/** Closest point on any collider within maxDistance of `point`. */
function closestPointWithin(
  state: RapierPluginState, point: RAPIER.Vector, maxDistance: number, excludeRb?: RAPIER.RigidBody,
): { collider: RAPIER.Collider; point: RAPIER.Vector; distance: number } | null {
  if (!(maxDistance >= 0)) return null;
  let best: { collider: RAPIER.Collider; point: RAPIER.Vector; distance: number } | null = null;
  for (const col of collidersNear(state, point, maxDistance, excludeRb)) {
    const proj = col.projectPoint(point, true);
    if (!proj) continue;
    const distance = Math.hypot(proj.point.x - point.x, proj.point.y - point.y, proj.point.z - point.z);
    if (distance <= maxDistance && (!best || distance < best.distance)) best = { collider: col, point: proj.point, distance };
  }
  return best;
}

/** Closest collider within maxDistance of a shape at a pose, measured with contactShape. */
function closestContactWithin(
  state: RapierPluginState, shape: RAPIER.Shape, pos: RAPIER.Vector, rot: RAPIER.Rotation, maxDistance: number, excludeRb?: RAPIER.RigidBody,
): { collider: RAPIER.Collider; contact: RAPIER.ShapeContact } | null {
  if (!(maxDistance >= 0)) return null;
  let best: { collider: RAPIER.Collider; contact: RAPIER.ShapeContact } | null = null;
  for (const col of collidersNear(state, pos, shapeBoundingRadius(shape) + maxDistance, excludeRb)) {
    const contact = col.contactShape(shape, pos, rot, maxDistance);
    if (contact && contact.distance <= maxDistance && (!best || contact.distance < best.contact.distance)) {
      best = { collider: col, contact };
    }
  }
  return best;
}

/**
 * Raycast with Havok's semantics: each result gets the hit point, normal,
 * distance from `from`, triangle index (mesh shapes), and the hit body, body
 * index (thin instances) and shape. With an array of results, hits are sorted
 * nearest first and fill the array; an empty array gets one result per hit.
 * `query.ignoreBody` excludes every collider of that body (all instances).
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

  if (Array.isArray(result) && results.length !== 1) {
    state.world.intersectionsWithRay(ray, maxToi, true, (hit) => {
      hits.push({ collider: hit.collider, toi: hit.timeOfImpact, normal: hit.normal, featureType: hit.featureType, featureId: hit.featureId });
      return true;
    }, filterFlags, filterGroups, undefined, undefined, predicate);
    hits.sort((x, y) => x.toi - y.toi);
    if (results.length === 0) {
      for (let i = 0; i < hits.length; i++) {
        const r = new PhysicsRaycastResult();
        r.reset(from, to);
        result.push(r);
      }
    }
  } else {
    const hit = state.world.castRayAndGetNormal(ray, maxToi, true, filterFlags, filterGroups, undefined, undefined, predicate);
    if (hit) hits.push({ collider: hit.collider, toi: hit.timeOfImpact, normal: hit.normal, featureType: hit.featureType, featureId: hit.featureId });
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

/** Index of the thin instance a collider belongs to, or undefined for ordinary bodies. */
function instanceIndexOf(state: RapierPluginState, body: PhysicsBody, collider: RAPIER.Collider): number | undefined {
  const instances = state.bodyToInstanceRigidBodies.get(body);
  if (!instances || instances.length === 0) return undefined;
  const parent = collider.parent();
  const index = parent ? instances.findIndex((rb) => rb.handle === parent.handle) : -1;
  return index >= 0 ? index : undefined;
}

export function shapeCast(state: RapierPluginState, query: IPhysicsShapeCastQuery, inputShapeResult: ShapeCastResult, hitShapeResult: ShapeCastResult): void {
  const rapierShape = createRapierShape(state, query.shape);
  if (!rapierShape) return;

  const dir = query.endPosition.subtract(query.startPosition);
  const maxToi = dir.length();
  if (maxToi === 0) return;
  const vel = dir.normalize();

  const shapePos = new state.rapier.Vector3(query.startPosition.x, query.startPosition.y, query.startPosition.z);
  const shapeRot = new state.rapier.Quaternion(query.rotation.x, query.rotation.y, query.rotation.z, query.rotation.w);
  const shapeVel = new state.rapier.Vector3(vel.x, vel.y, vel.z);

  const excludeRb = query.ignoreBody ? state.bodyToRigidBody.get(query.ignoreBody) ?? null : null;

  const hit = state.world.castShape(shapePos, shapeRot, shapeVel, rapierShape, 0, maxToi, true, undefined, undefined, undefined, excludeRb ?? undefined);
  if (hit) {
    const fraction = hit.time_of_impact / maxToi;
    const hitNormal = hit.normal1;
    const hitPoint = hit.witness1;

    inputShapeResult.setHitData(
      new Vector3(hitNormal.x, hitNormal.y, hitNormal.z),
      new Vector3(
        query.startPosition.x + vel.x * hit.time_of_impact,
        query.startPosition.y + vel.y * hit.time_of_impact,
        query.startPosition.z + vel.z * hit.time_of_impact,
      ),
    );
    inputShapeResult.setHitFraction(fraction);

    hitShapeResult.setHitData(
      new Vector3(hit.normal2.x, hit.normal2.y, hit.normal2.z),
      new Vector3(hitPoint.x, hitPoint.y, hitPoint.z),
    );
    hitShapeResult.setHitFraction(fraction);

    const info = findBodyForColliderHandle(state, hit.collider.handle);
    if (info) {
      hitShapeResult.body = info.body;
      hitShapeResult.shape = info.shape;
    }
  }
}

export function shapeProximity(state: RapierPluginState, query: IPhysicsShapeProximityCastQuery, inputShapeResult: ProximityCastResult, hitShapeResult: ProximityCastResult): void {
  const rapierShape = createRapierShape(state, query.shape);
  if (!rapierShape) return;

  const shapePos = new state.rapier.Vector3(query.position.x, query.position.y, query.position.z);
  const shapeRot = new state.rapier.Quaternion(query.rotation.x, query.rotation.y, query.rotation.z, query.rotation.w);
  const excludeRb = query.ignoreBody ? state.bodyToRigidBody.get(query.ignoreBody) ?? undefined : undefined;

  const best = closestContactWithin(state, rapierShape, shapePos, shapeRot, query.maxDistance, excludeRb);
  if (!best) return;

  // The hit collider is shape 1 in the contact, the query shape is shape 2.
  const { point1, point2, normal1, normal2 } = best.contact;
  const distance = Math.max(0, best.contact.distance);
  inputShapeResult.setHitData(new Vector3(normal2.x, normal2.y, normal2.z), new Vector3(point2.x, point2.y, point2.z));
  inputShapeResult.setHitDistance(distance);
  hitShapeResult.setHitData(new Vector3(normal1.x, normal1.y, normal1.z), new Vector3(point1.x, point1.y, point1.z));
  hitShapeResult.setHitDistance(distance);

  const info = findBodyForColliderHandle(state, best.collider.handle);
  if (info) {
    hitShapeResult.body = info.body;
    hitShapeResult.shape = info.shape;
  }
}

export function pointProximity(state: RapierPluginState, query: IPhysicsPointProximityQuery, result: ProximityCastResult): void {
  const point = new state.rapier.Vector3(query.position.x, query.position.y, query.position.z);

  const excludeRb = query.ignoreBody ? state.bodyToRigidBody.get(query.ignoreBody) ?? null : null;

  const projection = closestPointWithin(state, point, query.maxDistance, excludeRb ?? undefined);
  if (!projection) return;

  const dist = projection.distance;
  const normal = dist > 0
    ? new Vector3(
        (query.position.x - projection.point.x) / dist,
        (query.position.y - projection.point.y) / dist,
        (query.position.z - projection.point.z) / dist,
      )
    : new Vector3(0, 1, 0);

  result.setHitData(normal, new Vector3(projection.point.x, projection.point.y, projection.point.z));
  result.setHitDistance(dist);

  const info = findBodyForColliderHandle(state, projection.collider.handle);
  if (info) {
    result.body = info.body;
    result.shape = info.shape;
  }
}

// --- Local async query implementations (ShapeDescriptor-based) ---

function createRapierShapeFromDescriptor(state: RapierPluginState, desc: ShapeDescriptor): RAPIER.Shape | null {
  switch (desc.type) {
    case 'box': {
      const p = desc.params as BoxShapeParams;
      return new state.rapier.Cuboid(p.halfExtents.x, p.halfExtents.y, p.halfExtents.z);
    }
    case 'sphere': {
      const p = desc.params as SphereShapeParams;
      return new state.rapier.Ball(p.radius);
    }
    case 'capsule': {
      const p = desc.params as CapsuleShapeParams;
      return new state.rapier.Capsule(p.halfHeight, p.radius);
    }
    case 'cylinder': {
      const p = desc.params as CylinderShapeParams;
      return new state.rapier.Cylinder(p.halfHeight, p.radius);
    }
    case 'convex_hull': {
      const p = desc.params as ConvexHullShapeParams;
      return new state.rapier.ConvexPolyhedron(p.vertices, null);
    }
    default:
      return null;
  }
}

function resolveHitBodyId(state: RapierPluginState, body: PhysicsBody): string | undefined {
  return state.bodyToId.get(body);
}

export function shapeCastLocal(
  state: RapierPluginState,
  shape: ShapeDescriptor,
  startPosition: Vec3,
  endPosition: Vec3,
  rotation: Quat,
  ignoreBodyId?: string,
): ShapeCastResponse & { hitBody?: PhysicsBody } {
  const rapierShape = createRapierShapeFromDescriptor(state, shape);
  if (!rapierShape) return { queryId: 0, hit: false };

  const dx = endPosition.x - startPosition.x;
  const dy = endPosition.y - startPosition.y;
  const dz = endPosition.z - startPosition.z;
  const maxToi = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (maxToi === 0) return { queryId: 0, hit: false };

  const vel = new state.rapier.Vector3(dx / maxToi, dy / maxToi, dz / maxToi);
  const pos = new state.rapier.Vector3(startPosition.x, startPosition.y, startPosition.z);
  const rot = new state.rapier.Quaternion(rotation.x, rotation.y, rotation.z, rotation.w);

  const ignoreBody = ignoreBodyId ? state.bodyIdToPhysicsBody.get(ignoreBodyId) : undefined;
  const excludeRb = ignoreBody ? state.bodyToRigidBody.get(ignoreBody) ?? undefined : undefined;

  const hit = state.world.castShape(pos, rot, vel, rapierShape, 0, maxToi, true, undefined, undefined, undefined, excludeRb);
  if (!hit) return { queryId: 0, hit: false };

  const fraction = hit.time_of_impact / maxToi;
  const info = findBodyForColliderHandle(state, hit.collider.handle);
  const hitBodyId = info ? resolveHitBodyId(state, info.body) : undefined;

  return {
    queryId: 0,
    hit: true,
    hitBodyId,
    fraction,
    point: { x: hit.witness1.x, y: hit.witness1.y, z: hit.witness1.z },
    normal: { x: hit.normal1.x, y: hit.normal1.y, z: hit.normal1.z },
    hitBody: info?.body,
  };
}

export function shapeProximityLocal(
  state: RapierPluginState,
  shape: ShapeDescriptor,
  position: Vec3,
  rotation: Quat,
  maxDistance: number,
  ignoreBodyId?: string,
): ShapeProximityResponse & { hitBody?: PhysicsBody } {
  const rapierShape = createRapierShapeFromDescriptor(state, shape);
  if (!rapierShape) return { queryId: 0, hit: false };

  const pos = new state.rapier.Vector3(position.x, position.y, position.z);
  const rot = new state.rapier.Quaternion(rotation.x, rotation.y, rotation.z, rotation.w);
  const ignoreBody = ignoreBodyId ? state.bodyIdToPhysicsBody.get(ignoreBodyId) : undefined;
  const excludeRb = ignoreBody ? state.bodyToRigidBody.get(ignoreBody) ?? undefined : undefined;

  const best = closestContactWithin(state, rapierShape, pos, rot, maxDistance, excludeRb);
  if (!best) return { queryId: 0, hit: false };

  const info = findBodyForColliderHandle(state, best.collider.handle);
  const hitBodyId = info ? resolveHitBodyId(state, info.body) : undefined;
  const { point1, normal2 } = best.contact;

  // Same shape as the server's response: point on the hit body, normal from the query shape toward it.
  return {
    queryId: 0,
    hit: true,
    hitBodyId,
    distance: Math.max(0, best.contact.distance),
    point: { x: point1.x, y: point1.y, z: point1.z },
    normal: { x: normal2.x, y: normal2.y, z: normal2.z },
    hitBody: info?.body,
  };
}

export function pointProximityLocal(
  state: RapierPluginState,
  position: Vec3,
  maxDistance: number,
  ignoreBodyId?: string,
): PointProximityResponse & { hitBody?: PhysicsBody } {
  const point = new state.rapier.Vector3(position.x, position.y, position.z);

  const ignoreBody = ignoreBodyId ? state.bodyIdToPhysicsBody.get(ignoreBodyId) : undefined;
  const excludeRb = ignoreBody ? state.bodyToRigidBody.get(ignoreBody) ?? undefined : undefined;

  const projection = closestPointWithin(state, point, maxDistance, excludeRb);
  if (!projection) return { queryId: 0, hit: false };
  const dist = projection.distance;

  const info = findBodyForColliderHandle(state, projection.collider.handle);
  const hitBodyId = info ? resolveHitBodyId(state, info.body) : undefined;

  return {
    queryId: 0,
    hit: true,
    hitBodyId,
    distance: dist,
    point: { x: projection.point.x, y: projection.point.y, z: projection.point.z },
    normal: dist > 0
      ? { x: (position.x - projection.point.x) / dist, y: (position.y - projection.point.y) / dist, z: (position.z - projection.point.z) / dist }
      : { x: 0, y: 1, z: 0 },
    hitBody: info?.body,
  };
}
