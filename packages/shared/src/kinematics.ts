/**
 * Velocities on kinematic (Babylon: ANIMATED) bodies, and the default angular
 * damping, as Babylon's Havok plugin has them. Shared by the client and server.
 *
 * In Havok an ANIMATED body moves at the velocity it was given, unaffected by
 * gravity, forces, damping or collisions, and pushes dynamic bodies out of
 * its way. Rapier's position-based kinematic bodies only go where they are
 * told each step, so the velocity is kept here and turned into the next
 * position before every step; Rapier then derives the body's velocity from
 * that movement, which is what makes it push other bodies properly.
 */
import type RAPIER from '@dimforge/rapier3d-compat';
import type { Vec3 } from './types.js';

/** Havok bodies start with this angular damping (and no linear damping). */
export const DEFAULT_ANGULAR_DAMPING = 0.1;

export interface KinematicVelocity {
  lin: Vec3;
  ang: Vec3;
}

/** Velocities of kinematic bodies, by rigid-body handle. */
export type KinematicVelocities = Map<number, KinematicVelocity>;

const isZero = (v: Vec3) => v.x === 0 && v.y === 0 && v.z === 0;

/** Sets either part of a kinematic body's velocity; the other part is kept. */
export function setKinematicVelocity(velocities: KinematicVelocities, handle: number, lin?: Vec3, ang?: Vec3): void {
  const current = velocities.get(handle);
  const next = {
    lin: lin ? { x: lin.x, y: lin.y, z: lin.z } : current?.lin ?? { x: 0, y: 0, z: 0 },
    ang: ang ? { x: ang.x, y: ang.y, z: ang.z } : current?.ang ?? { x: 0, y: 0, z: 0 },
  };
  if (isZero(next.lin) && isZero(next.ang)) velocities.delete(handle);
  else velocities.set(handle, next);
}

/**
 * Changes a body's type, carrying its velocity across as Havok does: a moving
 * dynamic body made kinematic keeps moving, a moving kinematic body made
 * dynamic leaves with that velocity, and a fixed body has none.
 */
export function changeBodyType(
  rapier: typeof RAPIER, velocities: KinematicVelocities, rb: RAPIER.RigidBody, type: 'dynamic' | 'static' | 'kinematic',
): void {
  const kept = velocities.get(rb.handle);
  const lin = kept?.lin ?? rb.linvel();
  const ang = kept?.ang ?? rb.angvel();
  const carried = rb.isFixed() ? null : { lin: { x: lin.x, y: lin.y, z: lin.z }, ang: { x: ang.x, y: ang.y, z: ang.z } };
  velocities.delete(rb.handle);
  if (type === 'static') {
    rb.setBodyType(rapier.RigidBodyType.Fixed, true);
  } else if (type === 'kinematic') {
    rb.setBodyType(rapier.RigidBodyType.KinematicPositionBased, true);
    if (carried) setKinematicVelocity(velocities, rb.handle, carried.lin, carried.ang);
  } else {
    rb.setBodyType(rapier.RigidBodyType.Dynamic, true);
    if (carried) {
      rb.setLinvel(carried.lin, true);
      rb.setAngvel(carried.ang, true);
    }
  }
}

/**
 * Call before each world.step: tells every kinematic body with a velocity
 * where to be at the end of the step. Entries of bodies that are gone or no
 * longer kinematic are dropped.
 */
export function stepKinematicVelocities(world: RAPIER.World, velocities: KinematicVelocities): void {
  if (velocities.size === 0) return;
  const dt = world.timestep;
  for (const [handle, { lin, ang }] of velocities) {
    const rb = world.getRigidBody(handle);
    if (!rb || !rb.isValid() || !rb.isKinematic()) {
      velocities.delete(handle);
      continue;
    }
    if (!isZero(lin)) {
      const p = rb.translation();
      rb.setNextKinematicTranslation({ x: p.x + lin.x * dt, y: p.y + lin.y * dt, z: p.z + lin.z * dt });
    }
    if (!isZero(ang)) {
      // Rotate by the world-space angular velocity: q' = dq * q.
      const speed = Math.hypot(ang.x, ang.y, ang.z);
      const half = speed * dt * 0.5;
      const s = Math.sin(half) / speed;
      const d = { x: ang.x * s, y: ang.y * s, z: ang.z * s, w: Math.cos(half) };
      const q = rb.rotation();
      rb.setNextKinematicRotation({
        x: d.w * q.x + d.x * q.w + d.y * q.z - d.z * q.y,
        y: d.w * q.y - d.x * q.z + d.y * q.w + d.z * q.x,
        z: d.w * q.z + d.x * q.y - d.y * q.x + d.z * q.w,
        w: d.w * q.w - d.x * q.x - d.y * q.y - d.z * q.z,
      });
    }
  }
}
