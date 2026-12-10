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

/** Mass ratio between touching bodies above which the solver tends to jitter. */
export const DEFAULT_MASS_RATIO_WARNING = 1000;

/**
 * The masses of two colliders' bodies and their ratio (heavier / lighter), if
 * both bodies are dynamic and the ratio is at least `limit`; otherwise null.
 * Static and kinematic bodies are skipped: they behave as infinitely heavy.
 */
export function excessiveMassRatio(
  c1: RAPIER.Collider,
  c2: RAPIER.Collider,
  limit: number,
): { mass1: number; mass2: number; ratio: number } | null {
  const b1 = c1.parent();
  const b2 = c2.parent();
  if (!b1?.isDynamic() || !b2?.isDynamic() || b1.handle === b2.handle) return null;
  const mass1 = b1.mass();
  const mass2 = b2.mass();
  if (mass1 <= 0 || mass2 <= 0) return null;
  const ratio = Math.max(mass1, mass2) / Math.min(mass1, mass2);
  return ratio >= limit ? { mass1, mass2, ratio } : null;
}

/** The text of the one-time warning about an extreme mass ratio. */
export function massRatioWarningText(name1: string, name2: string, r: { mass1: number; mass2: number; ratio: number }, limit: number): string {
  const kg = (m: number) => (m >= 1 ? m.toFixed(1) : m.toPrecision(3));
  return `Bodies "${name1}" (${kg(r.mass1)} kg) and "${name2}" (${kg(r.mass2)} kg) touched with a mass ratio of ${Math.round(r.ratio)}:1. `
    + `Above about ${limit}:1 the solver can jitter (stacks shake, light bodies get pushed into heavy ones). `
    + 'Shown once; set massRatioWarning to false to turn it off.';
}
