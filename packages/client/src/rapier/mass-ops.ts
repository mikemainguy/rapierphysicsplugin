/**
 * Mass properties as Babylon's Havok plugin handles them: computed from each
 * collider's shape and density (default 1000 kg/m³), with any field the user
 * passed to setMassProperties replacing the computed value. The user's values
 * are kept per rigid body and re-applied whenever its colliders or their
 * densities change. Inertia is per unit of mass (Babylon's convention).
 */
import type RAPIER from '@dimforge/rapier3d-compat';
import { Vector3, Quaternion } from '@babylonjs/core';
import type { PhysicsBody, PhysicsMassProperties } from '@babylonjs/core';
import { applyMassProperties } from '@rapierphysicsplugin/shared';
import type { MassOverride, MassProps } from '@rapierphysicsplugin/shared';
import type { RapierPluginState } from './types.js';

function rigidBodiesWithColliders(state: RapierPluginState, body: PhysicsBody): Array<[RAPIER.RigidBody, RAPIER.Collider[]]> {
  const instances = state.bodyToInstanceRigidBodies.get(body);
  if (instances) {
    const cols = state.bodyToInstanceColliders.get(body) ?? [];
    return instances.map((rb, i) => [rb, cols[i] ?? []]);
  }
  const rb = state.bodyToRigidBody.get(body);
  return rb ? [[rb, state.bodyToColliders.get(body) ?? []]] : [];
}

function refreshRigidBody(state: RapierPluginState, rb: RAPIER.RigidBody, colliders: RAPIER.Collider[]) {
  const result = applyMassProperties(
    rb,
    colliders.map((collider) => ({ collider, density: state.colliderDensity.get(collider.handle) ?? state.defaultDensity })),
    state.userMassProps.get(rb),
  );
  state.massCache.set(rb, result);
  return result;
}

/** Re-applies mass properties to a body's rigid bodies (all instances, or one). */
export function refreshMass(state: RapierPluginState, body: PhysicsBody, instanceIndex?: number): void {
  rigidBodiesWithColliders(state, body).forEach(([rb, colliders], i) => {
    if (instanceIndex === undefined || instanceIndex === i) refreshRigidBody(state, rb, colliders);
  });
}

function cached(state: RapierPluginState, body: PhysicsBody, instanceIndex?: number) {
  const all = rigidBodiesWithColliders(state, body);
  const entry = all[instanceIndex ?? 0];
  if (!entry) return undefined;
  return state.massCache.get(entry[0]) ?? refreshRigidBody(state, entry[0], entry[1]);
}

function toBabylon(p: MassProps): PhysicsMassProperties {
  return {
    mass: p.mass,
    centerOfMass: new Vector3(p.centerOfMass.x, p.centerOfMass.y, p.centerOfMass.z),
    inertia: new Vector3(p.inertia.x, p.inertia.y, p.inertia.z),
    inertiaOrientation: new Quaternion(p.inertiaOrientation.x, p.inertiaOrientation.y, p.inertiaOrientation.z, p.inertiaOrientation.w),
  };
}

/** What Havok reports for a body with no shape: unit mass and inertia. */
const unit = (): PhysicsMassProperties => ({
  mass: 1, centerOfMass: Vector3.Zero(), inertia: Vector3.One(), inertiaOrientation: Quaternion.Identity(),
});

export function toMassOverride(p: PhysicsMassProperties): MassOverride {
  const v = (x?: Vector3) => (x ? { x: x.x, y: x.y, z: x.z } : undefined);
  const q = p.inertiaOrientation;
  return {
    mass: p.mass,
    centerOfMass: v(p.centerOfMass),
    inertia: v(p.inertia),
    inertiaOrientation: q ? { x: q.x, y: q.y, z: q.z, w: q.w } : undefined,
  };
}

/** Mass properties from the shape alone, ignoring what the user set (Babylon's computeMassProperties). */
export function computeMassProperties(state: RapierPluginState, body: PhysicsBody, instanceIndex?: number): PhysicsMassProperties {
  const c = cached(state, body, instanceIndex);
  return c ? toBabylon(c.shape) : unit();
}

/** Replaces the user's mass properties (like Havok, unset fields fall back to the shape's). */
export function setMassProperties(state: RapierPluginState, body: PhysicsBody, massProps: PhysicsMassProperties, instanceIndex?: number): void {
  const override = toMassOverride(massProps);
  rigidBodiesWithColliders(state, body).forEach(([rb, colliders], i) => {
    if (instanceIndex !== undefined && instanceIndex !== i) return;
    state.userMassProps.set(rb, override);
    refreshRigidBody(state, rb, colliders);
  });
}

/** The mass properties in effect. */
export function getMassProperties(state: RapierPluginState, body: PhysicsBody, instanceIndex?: number): PhysicsMassProperties {
  const c = cached(state, body, instanceIndex);
  return c ? toBabylon(c.effective) : unit();
}
