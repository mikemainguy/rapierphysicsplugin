import type RAPIER from '@dimforge/rapier3d-compat';
import type { Vec3, Quat } from './types.js';

/**
 * Density given to shapes that have none set, in kg/m³. Babylon's Havok plugin
 * uses 1000 (water), so a 1 m box weighs 1000 kg; Rapier's own default is 1.
 */
export const DEFAULT_DENSITY = 1000;

/**
 * Mass properties in Babylon's convention (as Havok reports them):
 * `centerOfMass` is in the body's local space and `inertia` is the principal
 * inertia per unit of mass, so the body's real inertia is `mass * inertia`.
 */
export interface MassProps {
  mass: number;
  centerOfMass: Vec3;
  inertia: Vec3;
  inertiaOrientation: Quat;
}

/** The fields a user set with setMassProperties; unset fields come from the shape. */
export type MassOverride = Partial<MassProps>;

export interface ColliderMass {
  collider: RAPIER.Collider;
  /** The density this collider should have when its mass comes from the shape. */
  density: number;
}

const ZERO = { x: 0, y: 0, z: 0 };
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };

function read(rb: RAPIER.RigidBody): MassProps {
  const mass = rb.mass();
  const com = rb.localCom();
  const inertia = rb.principalInertia();
  const frame = rb.principalInertiaLocalFrame();
  // A shape with no volume (e.g. a triangle mesh) has no mass. Havok falls back
  // to unit inertia in that case, so do the same.
  const perUnit = mass > 0
    ? { x: inertia.x / mass, y: inertia.y / mass, z: inertia.z / mass }
    : { x: 1, y: 1, z: 1 };
  return {
    mass,
    centerOfMass: { x: com.x, y: com.y, z: com.z },
    inertia: perUnit,
    inertiaOrientation: { x: frame.x, y: frame.y, z: frame.z, w: frame.w },
  };
}

function hasOverride(o: MassOverride | undefined): o is MassOverride {
  return !!o && (o.mass !== undefined || o.centerOfMass !== undefined || o.inertia !== undefined || o.inertiaOrientation !== undefined);
}

/**
 * Sets a rigid body's mass properties the way Babylon's Havok plugin does:
 * compute them from the colliders' shapes and densities, then replace each
 * field the user set. Inertia from the shape is scaled to the user's mass.
 * Takes effect immediately (no physics step needed).
 *
 * Returns the shape-only properties (Babylon's computeMassProperties) and the
 * effective ones (getMassProperties).
 */
export function applyMassProperties(
  rb: RAPIER.RigidBody,
  colliders: ColliderMass[],
  override?: MassOverride,
): { shape: MassProps; effective: MassProps } {
  for (const { collider, density } of colliders) collider.setDensity(density);
  rb.setAdditionalMassProperties(0, ZERO, ZERO, IDENTITY, false);
  rb.recomputeMassPropertiesFromColliders();
  const shape = read(rb);
  if (!hasOverride(override)) return { shape, effective: shape };

  const effective: MassProps = {
    mass: override.mass ?? shape.mass,
    centerOfMass: override.centerOfMass ?? shape.centerOfMass,
    inertia: override.inertia ?? shape.inertia,
    inertiaOrientation: override.inertiaOrientation ?? shape.inertiaOrientation,
  };
  const m = effective.mass;
  // The body's mass now comes entirely from the override, not from the colliders.
  for (const { collider } of colliders) collider.setDensity(0);
  rb.setAdditionalMassProperties(
    m,
    effective.centerOfMass,
    { x: effective.inertia.x * m, y: effective.inertia.y * m, z: effective.inertia.z * m },
    effective.inertiaOrientation,
    true,
  );
  rb.recomputeMassPropertiesFromColliders();
  return { shape, effective };
}
