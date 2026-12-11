import type {
  BodyDescriptor,
  BodyUpdates,
  Vec3,
  Quat,
  ContainerShapeParams,
} from '@rapierphysicsplugin/shared';
import type { PhysicsWorldContext } from './pw-types.js';
import {
  DEFAULT_CC_SNAP_DISTANCE, applyMassProperties, applyColliderMaterial, setKinematicVelocity, DEFAULT_ANGULAR_DAMPING,
  colliderDescFromDescriptor, assertIdLength, packGroups, applyBodyUpdates,
} from '@rapierphysicsplugin/shared';

export function addBody(ctx: PhysicsWorldContext, descriptor: BodyDescriptor): string {
  const { rapier, world } = ctx;
  const { id, shape, motionType, position, rotation, restitution, friction, frictionCombine, restitutionCombine, isTrigger } = descriptor;

  assertIdLength(id, 'Body id');
  if (ctx.bodyMap.has(id)) {
    throw new Error(`Body with id "${id}" already exists`);
  }

  let bodyDesc: import('@dimforge/rapier3d-compat').RigidBodyDesc;
  switch (motionType) {
    case 'dynamic':
      bodyDesc = rapier.RigidBodyDesc.dynamic();
      break;
    case 'static':
      bodyDesc = rapier.RigidBodyDesc.fixed();
      break;
    case 'kinematic':
      bodyDesc = rapier.RigidBodyDesc.kinematicPositionBased();
      break;
  }

  bodyDesc.setTranslation(position.x, position.y, position.z);
  bodyDesc.setRotation(new rapier.Quaternion(rotation.x, rotation.y, rotation.z, rotation.w));
  // Havok's defaults unless the descriptor says otherwise.
  bodyDesc.setLinearDamping(descriptor.linearDamping ?? 0);
  bodyDesc.setAngularDamping(descriptor.angularDamping ?? DEFAULT_ANGULAR_DAMPING);

  const rigidBody = world.createRigidBody(bodyDesc);
  if (frictionCombine !== undefined || restitutionCombine !== undefined) {
    ctx.bodyCombineModes.set(id, { friction: frictionCombine, restitution: restitutionCombine });
  }
  if (motionType === 'dynamic') {
    rigidBody.enableCcd(true);
  }

  const applyColliderProps = (desc: import('@dimforge/rapier3d-compat').ColliderDesc): void => {
    // Combine rules too: Babylon's defaults (friction minimum, restitution maximum) when unset.
    applyColliderMaterial(rapier, desc, { friction, restitution, frictionCombine, restitutionCombine });
    if (isTrigger) desc.setSensor(true);
    desc.setCollisionGroups(packGroups(descriptor.filterMembershipMask, descriptor.filterCollideMask));
    desc.setActiveEvents(rapier.ActiveEvents.COLLISION_EVENTS);
  };

  const colliders: import('@dimforge/rapier3d-compat').Collider[] = [];
  const densities: number[] = [];

  if (shape.type === 'container') {
    const cp = shape.params as ContainerShapeParams;
    for (const child of cp.children) {
      const childDesc = colliderDescFromDescriptor(rapier, child.shape);
      if (!childDesc) continue;
      if (child.translation) {
        childDesc.setTranslation(child.translation.x, child.translation.y, child.translation.z);
      }
      if (child.rotation) {
        childDesc.setRotation(new rapier.Quaternion(child.rotation.x, child.rotation.y, child.rotation.z, child.rotation.w));
      }
      applyColliderProps(childDesc);
      const col = world.createCollider(childDesc, rigidBody);
      ctx.colliderHandleToBodyId.set(col.handle, id);
      colliders.push(col);
      densities.push(child.shape.density ?? shape.density ?? ctx.defaultDensity);
    }
  } else {
    const colliderDesc = colliderDescFromDescriptor(rapier, shape);
    if (colliderDesc) {
      applyColliderProps(colliderDesc);
      const col = world.createCollider(colliderDesc, rigidBody);
      ctx.colliderHandleToBodyId.set(col.handle, id);
      colliders.push(col);
      densities.push(shape.density ?? ctx.defaultDensity);
    }
  }

  // Mass from the shapes and their densities, with any mass, centre of mass
  // or inertia in the descriptor replacing the computed value (as Havok does).
  applyMassProperties(
    rigidBody,
    colliders.map((collider, i) => ({ collider, density: densities[i] })),
    motionType === 'dynamic'
      ? { mass: descriptor.mass, centerOfMass: descriptor.centerOfMass, inertia: descriptor.inertia, inertiaOrientation: descriptor.inertiaOrientation }
      : undefined,
  );

  ctx.bodyMap.set(id, rigidBody);
  ctx.colliderMap.set(id, colliders);
  ctx.colliderDensities.set(id, densities);
  for (const col of colliders) ctx.pendingColliders.set(col.handle, col);

  ctx.logger.debug({ bodyId: id, characterController: !!descriptor.characterController, colliders: colliders.length }, 'addBody');
  if (descriptor.characterController && colliders.length > 0) {
    const { keepDistance, characterMass } = descriptor.characterController;
    const controller = world.createCharacterController(keepDistance);
    controller.setApplyImpulsesToDynamicBodies(true);
    controller.setCharacterMass(characterMass);
    controller.setUp(new rapier.Vector3(0, 1, 0));
    const p = descriptor.position;
    ctx.characterControllerMap.set(id, {
      controller,
      colliderHandle: colliders[0].handle,
      lastTarget: { x: p.x, y: p.y, z: p.z },
      snapDistance: descriptor.characterController.snapDistance ?? DEFAULT_CC_SNAP_DISTANCE,
    });
  }

  return id;
}

/** Changes a body's trigger flag, filter masks, material or mass properties. Returns false, doing nothing, if there is no such body. */
export function updateBody(ctx: PhysicsWorldContext, id: string, updates: BodyUpdates): boolean {
  const colliders = ctx.colliderMap.get(id);
  if (!colliders) return false;
  applyBodyUpdates(ctx.rapier, colliders, updates);
  const body = ctx.bodyMap.get(id);
  if (updates.massProperties && body?.isDynamic()) {
    const densities = ctx.colliderDensities.get(id) ?? [];
    applyMassProperties(body, colliders.map((collider, i) => ({ collider, density: densities[i] ?? ctx.defaultDensity })), updates.massProperties);
  }
  if (updates.material) {
    // For the combine-mode warning, which compares the two bodies' modes.
    const { frictionCombine, restitutionCombine } = updates.material;
    if (frictionCombine !== undefined || restitutionCombine !== undefined) ctx.bodyCombineModes.set(id, { friction: frictionCombine, restitution: restitutionCombine });
    else ctx.bodyCombineModes.delete(id);
  }
  return true;
}

export function removeBody(ctx: PhysicsWorldContext, id: string): void {
  const body = ctx.bodyMap.get(id);
  if (!body) return;

  const ccEntry = ctx.characterControllerMap.get(id);
  if (ccEntry) {
    ctx.world.removeCharacterController(ccEntry.controller);
    ctx.characterControllerMap.delete(id);
  }

  const colliders = ctx.colliderMap.get(id);
  if (colliders) {
    for (const col of colliders) {
      ctx.colliderHandleToBodyId.delete(col.handle);
      ctx.pendingColliders.delete(col.handle);
    }
  }

  ctx.world.removeRigidBody(body);
  ctx.bodyMap.delete(id);
  ctx.bodyCombineModes.delete(id);
  ctx.colliderDensities.delete(id);
  ctx.colliderMap.delete(id);
}

export function applyForce(ctx: PhysicsWorldContext, id: string, force: Vec3, point?: Vec3): void {
  const body = ctx.bodyMap.get(id);
  if (!body) return;

  if (point) {
    body.addForceAtPoint(
      new ctx.rapier.Vector3(force.x, force.y, force.z),
      new ctx.rapier.Vector3(point.x, point.y, point.z),
      true,
    );
  } else {
    body.addForce(new ctx.rapier.Vector3(force.x, force.y, force.z), true);
  }
  ctx.forcedBodies.add(body.handle);
}

export function applyImpulse(ctx: PhysicsWorldContext, id: string, impulse: Vec3, point?: Vec3): void {
  const body = ctx.bodyMap.get(id);
  if (!body) return;

  if (point) {
    body.applyImpulseAtPoint(
      new ctx.rapier.Vector3(impulse.x, impulse.y, impulse.z),
      new ctx.rapier.Vector3(point.x, point.y, point.z),
      true,
    );
  } else {
    body.applyImpulse(new ctx.rapier.Vector3(impulse.x, impulse.y, impulse.z), true);
  }
}

export function setBodyVelocity(ctx: PhysicsWorldContext, id: string, linVel: Vec3, angVel?: Vec3): void {
  const body = ctx.bodyMap.get(id);
  if (!body) return;

  // A kinematic body moves at this velocity until told otherwise (see shared/kinematics.ts).
  if (body.isKinematic()) {
    setKinematicVelocity(ctx.kinematicVelocities, body.handle, linVel, angVel);
    return;
  }
  body.setLinvel(new ctx.rapier.Vector3(linVel.x, linVel.y, linVel.z), true);
  if (angVel) {
    body.setAngvel(new ctx.rapier.Vector3(angVel.x, angVel.y, angVel.z), true);
  }
}

export function setBodyAngularVelocity(ctx: PhysicsWorldContext, id: string, angVel: Vec3): void {
  const body = ctx.bodyMap.get(id);
  if (!body) return;
  if (body.isKinematic()) setKinematicVelocity(ctx.kinematicVelocities, body.handle, undefined, angVel);
  else body.setAngvel(new ctx.rapier.Vector3(angVel.x, angVel.y, angVel.z), true);
}

export function setBodyDamping(ctx: PhysicsWorldContext, id: string, linearDamping?: number, angularDamping?: number): void {
  const body = ctx.bodyMap.get(id);
  if (!body) return;
  const ok = (d: number | undefined): d is number => typeof d === 'number' && Number.isFinite(d) && d >= 0;
  if (ok(linearDamping)) body.setLinearDamping(linearDamping);
  if (ok(angularDamping)) body.setAngularDamping(angularDamping);
}

export function setBodyPosition(ctx: PhysicsWorldContext, id: string, position: Vec3): void {
  const body = ctx.bodyMap.get(id);
  if (!body) return;

  const vec = new ctx.rapier.Vector3(position.x, position.y, position.z);
  if (body.isKinematic()) {
    // A position replaces any velocity the body had.
    ctx.kinematicVelocities.delete(body.handle);
    if (ctx.logger.isLevelEnabled('trace')) {
      const prev = body.translation();
      const ts = ctx.world.timestep;
      ctx.logger.trace({
        bodyId: id,
        prev: { x: prev.x, y: prev.y, z: prev.z },
        next: position,
        inferredVel: { x: (position.x - prev.x) / ts, y: (position.y - prev.y) / ts, z: (position.z - prev.z) / ts },
      }, 'kinematic setPosition');
    }

    const ccEntry = ctx.characterControllerMap.get(id);
    if (ccEntry) {
      // Sync collider positions so computeColliderMovement sees current state
      ctx.world.propagateModifiedBodyPositionsToColliders();

      const cur = body.translation();
      const last = ccEntry.lastTarget;
      ccEntry.lastTarget = { x: position.x, y: position.y, z: position.z };

      // If the server's copy has fallen too far behind the reported position,
      // teleport rather than catching up: closing a large gap in one step
      // would hit dynamic bodies far harder than the client's own movement.
      const gx = position.x - cur.x;
      const gy = position.y - cur.y;
      const gz = position.z - cur.z;
      if (gx * gx + gy * gy + gz * gz > ccEntry.snapDistance * ccEntry.snapDistance) {
        body.setTranslation(vec, true);
        return;
      }

      // Otherwise move only by the client's per-step movement, as local mode does.
      const displacement = new ctx.rapier.Vector3(
        position.x - last.x,
        position.y - last.y,
        position.z - last.z,
      );
      const collider = ctx.world.getCollider(ccEntry.colliderHandle);
      ccEntry.controller.computeColliderMovement(
        collider,
        displacement,
        ctx.rapier.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        (col: import('@dimforge/rapier3d-compat').Collider) => col.handle !== ccEntry.colliderHandle,
      );
      let computed = ccEntry.controller.computedMovement();
      if (ctx.pendingColliders.size > 0) {
        computed = clampToPendingColliders(ctx, collider, ccEntry.controller.offset(), computed);
      }
      body.setNextKinematicTranslation(new ctx.rapier.Vector3(
        cur.x + computed.x,
        cur.y + computed.y,
        cur.z + computed.z,
      ));
    } else {
      body.setNextKinematicTranslation(vec);
    }
  } else {
    body.setTranslation(vec, true);
  }
}

export function setBodyRotation(ctx: PhysicsWorldContext, id: string, rotation: Quat): void {
  const body = ctx.bodyMap.get(id);
  if (!body) return;

  body.setRotation(
    new ctx.rapier.Quaternion(rotation.x, rotation.y, rotation.z, rotation.w),
    true,
  );
}

/**
 * Shorten a character's movement so it stops at any collider created since the
 * last step. The character controller cannot see those yet (Rapier adds them to
 * its scene queries during the step), so without this the character would pass
 * into them and the next step would shove them apart.
 *
 * Runs only when there are pending colliders, i.e. on the tick after bodies are
 * added. Each check is a single shape cast against one collider. Movement is
 * stopped short rather than slid along the surface; from the next tick the
 * controller sees the body and handles sliding and pushing as usual.
 */
function clampToPendingColliders(
  ctx: PhysicsWorldContext,
  charCollider: import('@dimforge/rapier3d-compat').Collider,
  offset: number,
  movement: { x: number; y: number; z: number },
): { x: number; y: number; z: number } {
  if (movement.x === 0 && movement.y === 0 && movement.z === 0) return movement;

  const charBody = charCollider.parent();
  const zero = new ctx.rapier.Vector3(0, 0, 0);
  const vel = new ctx.rapier.Vector3(movement.x, movement.y, movement.z);
  let toi = 1;

  for (const other of ctx.pendingColliders.values()) {
    if (other.handle === charCollider.handle || other.isSensor()) continue;
    if (charBody && other.parent()?.handle === charBody.handle) continue;
    // Time of impact as a fraction of this step's movement, keeping the
    // controller's skin distance (offset) from the surface.
    const hit = charCollider.castCollider(vel, other, zero, offset, toi, true);
    if (hit && hit.time_of_impact < toi) toi = hit.time_of_impact;
  }

  if (toi >= 1) return movement;
  ctx.logger.debug({ toi, pending: ctx.pendingColliders.size }, 'character movement clamped by new collider');
  return { x: movement.x * toi, y: movement.y * toi, z: movement.z * toi };
}
