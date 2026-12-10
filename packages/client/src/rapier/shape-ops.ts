import type RAPIER from '@dimforge/rapier3d-compat';
import { Vector3, BoundingBox, PhysicsShapeType } from '@babylonjs/core';
import type {
  PhysicsBody,
  PhysicsShape,
  PhysicsShapeParameters,
  PhysicsMaterial,
  Nullable,
  Quaternion,
} from '@babylonjs/core';
import type { RapierPluginState } from './types.js';
import type { ShapeDescriptor, Vec3, Quat } from '@rapierphysicsplugin/shared';
import type { ShapeRawData } from './types.js';
import { cloneCollider } from './body-ops.js';
import { refreshMass } from './mass-ops.js';
import { applyColliderMaterial } from '@rapierphysicsplugin/shared';
import { resolveShape, colliderDescFromDescriptor, composePose, rotateVec } from './shape-resolve.js';
import { geometryFromShape } from './geometry-ops.js';

export function initShape(state: RapierPluginState, shape: PhysicsShape, type: PhysicsShapeType, options: PhysicsShapeParameters): void {
  let colliderDesc: RAPIER.ColliderDesc | null = null;

  if (type === PhysicsShapeType.CONTAINER) {
    // Placeholder; a container's colliders come from its children.
    colliderDesc = state.rapier.ColliderDesc.ball(0.001);
  } else {
    const resolved = resolveShape(type, options);
    if (resolved) {
      colliderDesc = colliderDescFromDescriptor(state.rapier, resolved.descriptor);
      if (colliderDesc) {
        const { translation: t, rotation: r } = resolved;
        if (t) colliderDesc.setTranslation(t.x, t.y, t.z);
        if (r) colliderDesc.setRotation(new state.rapier.Quaternion(r.x, r.y, r.z, r.w));
        const raw = rawDataFor(resolved.descriptor);
        if (raw) state.shapeRawData.set(shape, raw);
      }
    }
  }

  // Shapes that cannot be built (no mesh, degenerate hull, missing heightfield
  // data) fall back to a small ball so the body still exists.
  state.shapeToColliderDesc.set(shape, colliderDesc ?? state.rapier.ColliderDesc.ball(0.5));
  state.shapeTypeMap.set(shape, type);
}

function rawDataFor(desc: ShapeDescriptor): ShapeRawData | null {
  const p = desc.params as Record<string, any>;
  switch (desc.type) {
    case 'mesh': return { vertices: p.vertices, indices: p.indices };
    case 'convex_hull': return { vertices: p.vertices };
    case 'heightfield':
      return { heights: p.heights, nrows: p.numSamplesZ - 1, ncols: p.numSamplesX - 1, sizeX: p.sizeX, sizeZ: p.sizeZ };
    default: return null;
  }
}

export function setShape(state: RapierPluginState, body: PhysicsBody, shape: Nullable<PhysicsShape>): void {
  const rb = state.bodyToRigidBody.get(body);
  if (!rb) return;

  const oldShape = state.bodyToShape.get(body);
  if (oldShape) {
    state.shapeToBody.delete(oldShape);
    state.bodyToShape.delete(body);
  }

  const existing = state.bodyToColliders.get(body) ?? [];
  for (const col of existing) {
    state.colliderHandleToBody.delete(col.handle);
    state.colliderDensity.delete(col.handle);
    state.world.removeCollider(col, false);
  }

  if (!shape) {
    state.bodyToColliders.set(body, []);
    return;
  }

  state.bodyToShape.set(body, shape);
  state.shapeToBody.set(shape, body);

  const shapeType = state.shapeTypeMap.get(shape);
  if (shapeType === PhysicsShapeType.CONTAINER) {
    rebuildCompoundColliders(state, body, shape);
    return;
  }

  const desc = state.shapeToColliderDesc.get(shape);
  if (!desc) return;

  const collider = state.world.createCollider(desc, rb);
  applyShapePropertiesToCollider(state, collider, shape);
  state.colliderHandleToBody.set(collider.handle, body);
  state.bodyToColliders.set(body, [collider]);

  // Create colliders for each instance RigidBody
  const instanceBodies = state.bodyToInstanceRigidBodies.get(body);
  if (instanceBodies) {
    const instanceColliders = state.bodyToInstanceColliders.get(body) ?? [];
    for (let i = 0; i < instanceBodies.length; i++) {
      const instRb = instanceBodies[i];
      // Skip instance 0 if it shares the same rb as the single-body entry
      if (instRb === rb) {
        instanceColliders[i] = [collider];
        continue;
      }
      const instCollider = cloneCollider(state, collider, instRb);
      if (!instCollider) continue;
      state.colliderHandleToBody.set(instCollider.handle, body);
      instanceColliders[i] = [instCollider];
    }
    state.bodyToInstanceColliders.set(body, instanceColliders);
  }
  refreshMass(state, body);
}

export function disposeShape(state: RapierPluginState, shape: PhysicsShape): void {
  state.shapeToColliderDesc.delete(shape);
  state.shapeTypeMap.delete(shape);
  state.shapeMaterialMap.delete(shape);
  state.shapeDensityMap.delete(shape);
  state.shapeFilterMembership.delete(shape);
  state.shapeFilterCollide.delete(shape);
  state.triggerShapes.delete(shape);
  state.compoundChildren.delete(shape);
  state.shapeToBody.delete(shape);
  state.shapeRawData.delete(shape);
}

/** Rapier has one friction coefficient: warn once that staticFriction is not used. */
function checkStaticFriction(state: RapierPluginState, material: PhysicsMaterial): void {
  if (!state.materialWarnings || state.staticFrictionWarned) return;
  const { staticFriction, friction } = material;
  if (staticFriction === undefined || staticFriction === (friction ?? 0.5)) return;
  state.staticFrictionWarned = true;
  console.warn(`[rapierphysicsplugin] staticFriction (${staticFriction}) is not used: Rapier has one friction coefficient, `
    + `so bodies slide with friction ${friction ?? 0.5} and start sliding at that value too. `
    + 'Shown once; set materialWarnings to false to turn it off.');
}

export function setMaterial(state: RapierPluginState, shape: PhysicsShape, material: PhysicsMaterial): void {
  state.shapeMaterialMap.set(shape, material);
  checkStaticFriction(state, material);
  for (const collider of getCollidersForShape(state, shape)) applyColliderMaterial(state.rapier, collider, material);
}

export function getMaterial(state: RapierPluginState, shape: PhysicsShape): PhysicsMaterial {
  return state.shapeMaterialMap.get(shape) ?? { friction: 0.5, restitution: 0 };
}

export function setDensity(state: RapierPluginState, shape: PhysicsShape, density: number): void {
  state.shapeDensityMap.set(shape, density);
  const bodies = new Set<PhysicsBody>();
  for (const collider of getCollidersForShape(state, shape)) {
    state.colliderDensity.set(collider.handle, density);
    const body = state.colliderHandleToBody.get(collider.handle);
    if (body) bodies.add(body);
  }
  for (const body of bodies) refreshMass(state, body);
}

export function getDensity(state: RapierPluginState, shape: PhysicsShape): number {
  return state.shapeDensityMap.get(shape) ?? state.defaultDensity;
}

export function setTrigger(state: RapierPluginState, shape: PhysicsShape, isTrigger: boolean): void {
  if (isTrigger) {
    state.triggerShapes.add(shape);
  } else {
    state.triggerShapes.delete(shape);
  }
  for (const collider of getCollidersForShape(state, shape)) {
    collider.setSensor(isTrigger);
  }
}

export function setShapeFilterMembershipMask(state: RapierPluginState, shape: PhysicsShape, membershipMask: number): void {
  state.shapeFilterMembership.set(shape, membershipMask);
  applyCollisionGroups(state, shape);
}

export function getShapeFilterMembershipMask(state: RapierPluginState, shape: PhysicsShape): number {
  return state.shapeFilterMembership.get(shape) ?? 0xFFFFFFFF;
}

export function setShapeFilterCollideMask(state: RapierPluginState, shape: PhysicsShape, collideMask: number): void {
  state.shapeFilterCollide.set(shape, collideMask);
  applyCollisionGroups(state, shape);
}

export function getShapeFilterCollideMask(state: RapierPluginState, shape: PhysicsShape): number {
  return state.shapeFilterCollide.get(shape) ?? 0xFFFFFFFF;
}

export function addChild(state: RapierPluginState, shape: PhysicsShape, newChild: PhysicsShape, translation?: Vector3, rotation?: Quaternion, scale?: Vector3): void {
  let children = state.compoundChildren.get(shape);
  if (!children) {
    children = [];
    state.compoundChildren.set(shape, children);
  }
  // Copy: Babylon's addChildFromParent passes shared temporary vectors (TmpVectors).
  children.push({ child: newChild, translation: translation?.clone(), rotation: rotation?.clone(), scale: scale?.clone() });

  const body = state.shapeToBody.get(shape);
  if (body) {
    rebuildCompoundColliders(state, body, shape);
  }
}

export function removeChild(state: RapierPluginState, shape: PhysicsShape, childIndex: number): void {
  const children = state.compoundChildren.get(shape);
  if (!children || childIndex < 0 || childIndex >= children.length) return;
  children.splice(childIndex, 1);

  const body = state.shapeToBody.get(shape);
  if (body) {
    rebuildCompoundColliders(state, body, shape);
  }
}

export function getNumChildren(state: RapierPluginState, shape: PhysicsShape): number {
  return state.compoundChildren.get(shape)?.length ?? 0;
}

/** Bounding box of a shape in its own (body) space, as Babylon's Havok plugin reports it. */
export function getBoundingBox(state: RapierPluginState, shape: PhysicsShape): BoundingBox {
  const box = shapeLocalAabb(state, shape);
  if (!box) return new BoundingBox(new Vector3(-0.5, -0.5, -0.5), new Vector3(0.5, 0.5, 0.5));
  return new BoundingBox(box.min, box.max);
}

/** The body's shape box in body space, with the body's world matrix (minimumWorld/maximumWorld are world-space). */
export function getBodyBoundingBox(state: RapierPluginState, body: PhysicsBody): BoundingBox {
  const shape = state.bodyToShape.get(body);
  const box = shape ? shapeLocalAabb(state, shape) : null;
  const min = box?.min ?? new Vector3(-0.5, -0.5, -0.5);
  const max = box?.max ?? new Vector3(0.5, 0.5, 0.5);
  return new BoundingBox(min, max, body.transformNode.getWorldMatrix());
}

function shapeLocalAabb(state: RapierPluginState, shape: PhysicsShape): { min: Vector3; max: Vector3 } | null {
  const acc = { min: new Vector3(Infinity, Infinity, Infinity), max: new Vector3(-Infinity, -Infinity, -Infinity) };
  if (state.shapeTypeMap.get(shape) === PhysicsShapeType.CONTAINER) {
    for (const entry of state.compoundChildren.get(shape) ?? []) {
      const desc = state.shapeToColliderDesc.get(entry.child);
      if (!desc) continue;
      const pose = composePose(entry.translation, entry.rotation, desc.translation, desc.rotation);
      extendAabb(state.rapier, acc, desc.shape, pose.translation, pose.rotation);
    }
  } else {
    const desc = state.shapeToColliderDesc.get(shape);
    if (desc) extendAabb(state.rapier, acc, desc.shape, desc.translation, desc.rotation);
  }
  return Number.isFinite(acc.min.x) ? acc : null;
}

function extendAabb(
  rapier: typeof RAPIER, acc: { min: Vector3; max: Vector3 }, shape: RAPIER.Shape, t: Vec3, r: Quat,
): void {
  const add = (x: number, y: number, z: number) => {
    acc.min.x = Math.min(acc.min.x, x); acc.min.y = Math.min(acc.min.y, y); acc.min.z = Math.min(acc.min.z, z);
    acc.max.x = Math.max(acc.max.x, x); acc.max.y = Math.max(acc.max.y, y); acc.max.z = Math.max(acc.max.z, z);
  };
  const addHalfExtents = (e: Vec3) => {
    add(t.x - e.x, t.y - e.y, t.z - e.z);
    add(t.x + e.x, t.y + e.y, t.z + e.z);
  };

  // Round shapes are exact analytically; tessellating them would undershoot when rotated.
  switch (shape.type) {
    case rapier.ShapeType.Ball: {
      const rad = (shape as RAPIER.Ball).radius;
      addHalfExtents({ x: rad, y: rad, z: rad });
      return;
    }
    case rapier.ShapeType.Capsule:
    case rapier.ShapeType.Cylinder: {
      const { halfHeight: hh, radius: rad } = shape as RAPIER.Capsule;
      const axis = rotateVec(r, { x: 0, y: 1, z: 0 });
      const ext = shape.type === rapier.ShapeType.Capsule
        ? (a: number) => Math.abs(a) * hh + rad
        : (a: number) => Math.abs(a) * hh + rad * Math.sqrt(Math.max(0, 1 - a * a));
      addHalfExtents({ x: ext(axis.x), y: ext(axis.y), z: ext(axis.z) });
      return;
    }
    default: {
      const geo = geometryFromShape(rapier, shape);
      if (!geo) return;
      const p = geo.positions;
      for (let i = 0; i < p.length; i += 3) {
        const v = rotateVec(r, { x: p[i], y: p[i + 1], z: p[i + 2] });
        add(v.x + t.x, v.y + t.y, v.z + t.z);
      }
    }
  }
}

function getCollidersForShape(state: RapierPluginState, shape: PhysicsShape): RAPIER.Collider[] {
  const body = state.shapeToBody.get(shape);
  if (!body) return [];
  return state.bodyToColliders.get(body) ?? [];
}

function applyCollisionGroups(state: RapierPluginState, shape: PhysicsShape): void {
  const membership = state.shapeFilterMembership.get(shape) ?? 0xFFFF;
  const collide = state.shapeFilterCollide.get(shape) ?? 0xFFFF;
  const groups = ((membership & 0xFFFF) << 16) | (collide & 0xFFFF);
  for (const collider of getCollidersForShape(state, shape)) {
    collider.setCollisionGroups(groups);
  }
}

function applyShapePropertiesToCollider(state: RapierPluginState, collider: RAPIER.Collider, shape: PhysicsShape): void {
  // Combine rules too: Babylon's defaults (friction minimum, restitution maximum) when unset.
  applyColliderMaterial(state.rapier, collider, state.shapeMaterialMap.get(shape));
  // Applied to the collider by refreshMass, together with any mass override.
  state.colliderDensity.set(collider.handle, state.shapeDensityMap.get(shape) ?? state.defaultDensity);
  if (state.triggerShapes.has(shape)) collider.setSensor(true);
  const membership = state.shapeFilterMembership.get(shape) ?? 0xFFFF;
  const collide = state.shapeFilterCollide.get(shape) ?? 0xFFFF;
  const groups = ((membership & 0xFFFF) << 16) | (collide & 0xFFFF);
  collider.setCollisionGroups(groups);
  collider.setActiveEvents(state.rapier.ActiveEvents.COLLISION_EVENTS);
}

function rebuildCompoundColliders(state: RapierPluginState, body: PhysicsBody, shape: PhysicsShape): void {
  const rb = state.bodyToRigidBody.get(body);
  if (!rb) return;

  const existing = state.bodyToColliders.get(body) ?? [];
  for (const col of existing) {
    state.colliderHandleToBody.delete(col.handle);
    state.colliderDensity.delete(col.handle);
    state.world.removeCollider(col, false);
  }

  const children = state.compoundChildren.get(shape) ?? [];
  const newColliders: RAPIER.Collider[] = [];

  for (const entry of children) {
    const childDesc = state.shapeToColliderDesc.get(entry.child);
    if (!childDesc) continue;

    // The child's own offset (e.g. a box centre) inside its container slot.
    // Applied to the collider, not the descriptor: the child shape may be
    // shared by several slots or used on its own elsewhere.
    const pose = composePose(entry.translation, entry.rotation, childDesc.translation, childDesc.rotation);
    const collider = state.world.createCollider(childDesc, rb);
    collider.setTranslationWrtParent(pose.translation);
    collider.setRotationWrtParent(pose.rotation);
    applyShapePropertiesToCollider(state, collider, shape);
    // Each part weighs by its own density, else the container's, else the default.
    const density = state.shapeDensityMap.get(entry.child) ?? state.shapeDensityMap.get(shape) ?? state.defaultDensity;
    state.colliderDensity.set(collider.handle, density);
    state.colliderHandleToBody.set(collider.handle, body);
    newColliders.push(collider);
  }

  state.bodyToColliders.set(body, newColliders);
  refreshMass(state, body);
}
