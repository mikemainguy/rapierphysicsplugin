import {
  Vector3,
  Quaternion,
  PhysicsShapeType,
} from '@babylonjs/core';
import { resolveShape, composePose } from '../rapier/shape-resolve.js';
import type {
  PhysicsBody,
  PhysicsShape,
  PhysicsShapeParameters,
  PhysicsMassProperties,
  PhysicsMotionType,
} from '@babylonjs/core';
import type {
  BodyDescriptor,
  BodyUpdates,
  ShapeDescriptor,
  ContainerChildShape,
} from '@rapierphysicsplugin/shared';
import type { NetworkedPluginState, PendingBodyInfo, CachedShapeInfo } from './types.js';
import { toMassOverride } from '../rapier/mass-ops.js';
import { DEFAULT_ANGULAR_DAMPING, assertIdLength } from '@rapierphysicsplugin/shared';
import { motionTypeToWire } from './types.js';
export function onInitBody(
  state: NetworkedPluginState,
  body: PhysicsBody,
  motionType: PhysicsMotionType,
  position: Vector3,
  orientation: Quaternion,
): void {
  if (!state.scene && body.transformNode) {
    state.scene = body.transformNode.getScene();
  }

  if (state.remoteBodyCreationIds.size === 0) {
    state.pendingBodies.set(body, {
      motionType,
      position: position.clone(),
      orientation: orientation.clone(),
    });
  }
}

export function onInitShape(
  state: NetworkedPluginState,
  shape: PhysicsShape,
  type: PhysicsShapeType,
  options: PhysicsShapeParameters,
): void {
  state.shapeParamsCache.set(shape, { type, options });
}

export function onSetShape(
  state: NetworkedPluginState,
  body: PhysicsBody,
  shape: PhysicsShape | null,
  sendMesh: (body: PhysicsBody, bodyId: string) => void,
): void {
  if (state.remoteBodyCreationIds.size === 0 && shape) {
    const pending = state.pendingBodies.get(body);
    const shapeInfo = state.shapeParamsCache.get(shape);

    if (pending && shapeInfo) {
      const name = body.transformNode?.name;
      const bodyId = name || crypto.randomUUID();
      assertIdLength(bodyId, "Body id (the mesh's name)");
      state.bodyToId.set(body, bodyId);
      state.idToBody.set(bodyId, body);
      state.bodyIdToPhysicsBody.set(bodyId, body);
      // Fluid settings made before the body had an id.
      sendFluidSettings(state, body, 'pending');

      const record = { body, bodyId, pending, shapeInfo, shape, sent: false };
      state.pendingDescriptors.set(shape, record);
      state.pendingBodies.delete(body);

      queueMicrotask(() => {
        if (!record.sent) {
          record.sent = true;
          state.pendingDescriptors.delete(shape);
          const descriptor = buildDescriptor(state, body, bodyId, pending, shapeInfo, shape);
          if (descriptor) {
            state.syncClient.addBody(descriptor);
            sendMesh(body, bodyId);
          } else {
            // Body can't be serialized — unregister so it doesn't freeze
            console.error(`[RapierPlugin] Failed to serialize body "${bodyId}" (shape type: ${shapeInfo.type}) — unregistering`);
            state.bodyToId.delete(body);
            state.idToBody.delete(bodyId);
            state.bodyIdToPhysicsBody.delete(bodyId);
          }
        }
      });
    }
  }
}

/**
 * Sends a body's fluid settings (region and drag) to the server, once the body
 * has an id; the server keeps them by id, so they may arrive before the body.
 */
export function sendFluidSettings(state: NetworkedPluginState, body: PhysicsBody, what: 'region' | 'drag' | 'pending'): void {
  const bodyId = state.bodyToId.get(body);
  if (!bodyId) return;
  const region = state.fluidRegions.get(body);
  const drag = state.fluidBodies.get(body);
  // When the id is first assigned, only settings that exist need sending.
  if (what === 'region' || (what === 'pending' && region)) state.syncClient.setFluid({ target: 'region', bodyId, settings: region ?? null });
  if (what === 'drag' || (what === 'pending' && drag !== undefined)) state.syncClient.setFluid({ target: 'drag', bodyId, settings: drag ?? null });
}

export function onSetMassProperties(
  state: NetworkedPluginState,
  body: PhysicsBody,
  massProps: PhysicsMassProperties,
): void {
  // Like Havok, each call replaces what the user set before; all fields go to the server.
  state.bodyMassOverride.set(body, toMassOverride(massProps));
}

export function onExecuteStep(
  state: NetworkedPluginState,
  _delta: number,
  bodies: Array<PhysicsBody>,
): void {
  state.eventQueue.drainCollisionEvents(() => {});
  state.eventQueue.drainContactForceEvents(() => {});

  const clockSync = state.syncClient.getClockSync();
  const reconciler = state.syncClient.getReconciler();
  const interpolator = reconciler.getInterpolator();
  const serverTime = clockSync.getServerTime();

  interpolator.resetStats();

  for (const body of bodies) {
    const bodyId = state.bodyToId.get(body);
    if (!bodyId) continue;

    const interpolated = reconciler.getInterpolatedRemoteState(bodyId, serverTime);
    if (interpolated) {
      const tn = body.transformNode;
      if (tn) {
        tn.position.set(interpolated.position.x, interpolated.position.y, interpolated.position.z);
        if (!tn.rotationQuaternion) {
          tn.rotationQuaternion = new Quaternion();
        }
        tn.rotationQuaternion.set(
          interpolated.rotation.x,
          interpolated.rotation.y,
          interpolated.rotation.z,
          interpolated.rotation.w,
        );
      }

      const rb = state.bodyToRigidBody.get(body);
      if (rb) {
        rb.setTranslation(
          new state.rapier.Vector3(interpolated.position.x, interpolated.position.y, interpolated.position.z),
          false,
        );
        rb.setRotation(
          new state.rapier.Quaternion(
            interpolated.rotation.x,
            interpolated.rotation.y,
            interpolated.rotation.z,
            interpolated.rotation.w,
          ),
          false,
        );
      }
    }
  }
}

export function onSync(state: NetworkedPluginState, body: PhysicsBody): boolean {
  return state.bodyToId.has(body);
}

export function onRemoveBody(state: NetworkedPluginState, body: PhysicsBody): void {
  const bodyId = state.bodyToId.get(body);
  if (bodyId) {
    state.syncClient.removeBody(bodyId);
    const tn = body.transformNode;
    if (tn && !tn.isDisposed()) {
      tn.dispose();
    }

    state.bodyToId.delete(body);
    state.idToBody.delete(bodyId);
    state.bodyIdToPhysicsBody.delete(bodyId);
    state.remoteBodies.delete(bodyId);
    state.pendingBodies.delete(body);
    state.bodyMassOverride.delete(body);
  }
}

/**
 * Tells the server about a trigger or filter-mask change to a shape whose body
 * it already has. Before that the body's descriptor carries the values, and a
 * change that came from the server is not sent back.
 */
export function sendBodyUpdate(state: NetworkedPluginState, shape: PhysicsShape, updates: BodyUpdates): void {
  if (state.remoteBodyCreationIds.size > 0) return;
  const body = state.shapeToBody.get(shape);
  const bodyId = body && state.bodyToId.get(body);
  if (!bodyId) return;
  const waiting = state.pendingDescriptors.get(shape);
  if (waiting && !waiting.sent) return;
  state.syncClient.updateBody(bodyId, updates);
}

/**
 * Tells the server a body's mass properties as they now are locally, after
 * setMassProperties or a density change. All four are sent, so the server's
 * body matches the client's exactly whatever the server's own densities are.
 */
export function sendMassUpdate(state: NetworkedPluginState, body: PhysicsBody): void {
  if (state.remoteBodyCreationIds.size > 0) return;
  const bodyId = state.bodyToId.get(body);
  const rb = state.bodyToRigidBody.get(body);
  const mass = rb && state.massCache.get(rb)?.effective;
  if (!bodyId || !mass) return;
  const shape = state.bodyToShape.get(body);
  const waiting = shape && state.pendingDescriptors.get(shape);
  if (waiting && !waiting.sent) return;
  state.syncClient.updateBody(bodyId, { massProperties: { mass: mass.mass, centerOfMass: { ...mass.centerOfMass }, inertia: { ...mass.inertia }, inertiaOrientation: { ...mass.inertiaOrientation } } });
}

export function buildDescriptor(
  state: NetworkedPluginState,
  body: PhysicsBody,
  bodyId: string,
  pending: PendingBodyInfo,
  shapeInfo: CachedShapeInfo,
  shape: PhysicsShape,
): BodyDescriptor | null {
  const wireMotion = motionTypeToWire(pending.motionType);
  const shapeDescriptor = shapeInfoToDescriptor(shapeInfo, state, shape);
  if (!shapeDescriptor) return null;

  const material = state.shapeMaterialMap.get(shape) ?? {};
  const massOverride = state.bodyMassOverride.get(body);
  const rb = state.bodyToRigidBody.get(body);
  // The mass as computed locally (shape × density, or the user's), so the server matches it.
  const mass = massOverride?.mass ?? (rb ? rb.mass() : undefined);
  const owned = body.transformNode?.metadata?.owned === true;

  return {
    id: bodyId,
    shape: shapeDescriptor,
    motionType: wireMotion,
    position: { x: pending.position.x, y: pending.position.y, z: pending.position.z },
    rotation: { x: pending.orientation.x, y: pending.orientation.y, z: pending.orientation.z, w: pending.orientation.w },
    mass,
    centerOfMass: massOverride?.centerOfMass,
    inertia: massOverride?.inertia,
    inertiaOrientation: massOverride?.inertiaOrientation,
    // Damping set before the body was sent; later changes go as setDamping inputs.
    linearDamping: rb && rb.linearDamping() !== 0 ? rb.linearDamping() : undefined,
    angularDamping: rb && Math.abs(rb.angularDamping() - DEFAULT_ANGULAR_DAMPING) > 1e-9 ? rb.angularDamping() : undefined,
    friction: material.friction,
    restitution: material.restitution,
    frictionCombine: material.frictionCombine,
    restitutionCombine: material.restitutionCombine,
    // Without this the server builds a solid body: water regions become floors.
    isTrigger: state.triggerShapes.has(shape) || undefined,
    // Sent only when set: unset means every group, on the server too.
    filterMembershipMask: state.shapeFilterMembership.get(shape),
    filterCollideMask: state.shapeFilterCollide.get(shape),
    ownerId: owned ? (state.syncClient.getClientId() ?? '__self__') : undefined,
  };
}

/**
 * The wire descriptor for a Babylon shape, built by the same resolver as local
 * mode so client and server colliders match. Shapes with their own offset (box
 * or sphere centre, box rotation, capsule/cylinder axis) are sent as a
 * one-child container carrying that offset, which the server already supports.
 */
function withDensity(descriptor: ShapeDescriptor, density: number | undefined): ShapeDescriptor {
  return density === undefined ? descriptor : { ...descriptor, density };
}

export function shapeInfoToDescriptor(
  shapeInfo: CachedShapeInfo,
  state?: NetworkedPluginState,
  parentShape?: PhysicsShape,
): ShapeDescriptor | null {
  const { type, options } = shapeInfo;

  if (type === PhysicsShapeType.CONTAINER) {
    if (!state || !parentShape) return null;
    const wireChildren: ContainerChildShape[] = [];
    for (const entry of state.compoundChildren.get(parentShape) ?? []) {
      const childInfo = state.shapeParamsCache.get(entry.child);
      if (!childInfo) continue;
      const resolved = resolveShape(childInfo.type, childInfo.options);
      if (!resolved) continue;
      const pose = composePose(entry.translation, entry.rotation, resolved.translation, resolved.rotation);
      // Each part's own density, else the container's, as in local mode.
      const density = state.shapeDensityMap.get(entry.child) ?? state.shapeDensityMap.get(parentShape);
      wireChildren.push({ shape: withDensity(resolved.descriptor, density), translation: pose.translation, rotation: pose.rotation });
    }
    if (wireChildren.length === 0) return null;
    return { type: 'container', params: { children: wireChildren } };
  }

  const resolved = resolveShape(type, options);
  if (!resolved) return null;
  const density = parentShape ? state?.shapeDensityMap.get(parentShape) : undefined;
  if (!resolved.translation && !resolved.rotation) return withDensity(resolved.descriptor, density);
  return {
    type: 'container',
    params: { children: [{ shape: withDensity(resolved.descriptor, density), translation: resolved.translation, rotation: resolved.rotation }] },
  };
}
