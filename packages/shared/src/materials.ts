import type RAPIER from '@dimforge/rapier3d-compat';

/**
 * How two bodies' friction or restitution values are combined at a contact.
 * Same values as Babylon's PhysicsMaterialCombineMode, so either can be used.
 * When the two materials name different modes, Babylon uses the one later in
 * this list.
 */
export const CombineMode = {
  GEOMETRIC_MEAN: 0,
  MINIMUM: 1,
  MAXIMUM: 2,
  ARITHMETIC_MEAN: 3,
  MULTIPLY: 4,
} as const;
export type CombineModeValue = (typeof CombineMode)[keyof typeof CombineMode];

/** Babylon's default for friction: the smaller of the two values. */
export const DEFAULT_FRICTION_COMBINE: CombineModeValue = CombineMode.MINIMUM;
/** Babylon's default for restitution: the larger of the two values. */
export const DEFAULT_RESTITUTION_COMBINE: CombineModeValue = CombineMode.MAXIMUM;

const MODE_NAMES = ['geometric mean', 'minimum', 'maximum', 'arithmetic mean', 'multiply'];

/**
 * The Rapier rule for a Babylon combine mode. Rapier has no geometric mean;
 * the arithmetic mean is the nearest (equal when the values are equal, and
 * never more than (a+b)/2 - sqrt(ab) apart).
 */
export function toRapierCombineRule(rapier: typeof RAPIER, mode: number): RAPIER.CoefficientCombineRule {
  const R = rapier.CoefficientCombineRule;
  switch (mode) {
    case CombineMode.MINIMUM: return R.Min;
    case CombineMode.MAXIMUM: return R.Max;
    case CombineMode.MULTIPLY: return R.Multiply;
    default: return R.Average; // ARITHMETIC_MEAN, and GEOMETRIC_MEAN approximated
  }
}

/** Rapier's precedence when two colliders' rules differ: the higher wins. */
const RAPIER_PRECEDENCE: Record<number, number> = {
  [CombineMode.ARITHMETIC_MEAN]: 0,
  [CombineMode.GEOMETRIC_MEAN]: 0,
  [CombineMode.MINIMUM]: 1,
  [CombineMode.MULTIPLY]: 2,
  [CombineMode.MAXIMUM]: 3,
};

/**
 * Whether Rapier combines a pair of modes differently from Babylon. Babylon
 * uses the later mode in CombineMode's order; Rapier ranks its rules
 * differently and has no geometric mean. Returns what Babylon would use and
 * what Rapier uses, or null when they agree.
 */
export function combineModeMismatch(a: number, b: number): { babylon: string; rapier: string } | null {
  const babylon = Math.max(a, b);
  const rapier = RAPIER_PRECEDENCE[a] >= RAPIER_PRECEDENCE[b] ? a : b;
  const rapierRule = rapier === CombineMode.GEOMETRIC_MEAN ? CombineMode.ARITHMETIC_MEAN : rapier;
  if (babylon !== CombineMode.GEOMETRIC_MEAN && rapierRule === babylon) return null;
  return { babylon: MODE_NAMES[babylon], rapier: MODE_NAMES[rapierRule] };
}

/** The parts of a Babylon PhysicsMaterial that a collider uses. */
export interface ColliderMaterial {
  friction?: number;
  restitution?: number;
  frictionCombine?: number;
  restitutionCombine?: number;
}

/**
 * Sets a collider's (or collider description's) friction, restitution and
 * combine rules. Unset combine modes get Babylon's defaults (friction: minimum,
 * restitution: maximum); unset values keep the collider's own.
 */
export function applyColliderMaterial(
  rapier: typeof RAPIER,
  target: RAPIER.Collider | RAPIER.ColliderDesc,
  material: ColliderMaterial | undefined,
): void {
  if (material?.friction !== undefined) target.setFriction(material.friction);
  if (material?.restitution !== undefined) target.setRestitution(material.restitution);
  target.setFrictionCombineRule(toRapierCombineRule(rapier, material?.frictionCombine ?? DEFAULT_FRICTION_COMBINE));
  target.setRestitutionCombineRule(toRapierCombineRule(rapier, material?.restitutionCombine ?? DEFAULT_RESTITUTION_COMBINE));
}

/**
 * The text of the one-time warning when two touching bodies' combine modes
 * can't be combined the way Babylon would.
 */
export function combineModeWarningText(
  nameA: string,
  nameB: string,
  property: 'friction' | 'restitution',
  m: { babylon: string; rapier: string },
): string {
  return `Bodies "${nameA}" and "${nameB}" touched with ${property} combine modes that Rapier can't combine as Babylon does: `
    + `Babylon would use the ${m.babylon}, Rapier uses the ${m.rapier}. See the README's "Friction and restitution" section. `
    + 'Shown once; set materialWarnings to false to turn it off.';
}

/**
 * Restitution (bounciness) of common materials: 0 = no bounce, 1 = no energy
 * lost. Restitution belongs to a pair of surfaces, so these are rough values
 * against a hard surface. With Babylon's default combine mode (maximum), the
 * bouncier of two materials decides the bounce.
 */
export const Restitution = {
  NONE: 0,
  CLAY: 0,
  FOAM: 0.1,
  WOOD: 0.5,
  BASEBALL: 0.55,
  STEEL: 0.6,
  PLASTIC: 0.6,
  GLASS: 0.7,
  TENNIS_BALL: 0.75,
  BASKETBALL: 0.8,
  GOLF_BALL: 0.8,
  RUBBER: 0.8,
  SUPERBALL: 0.9,
} as const;

/**
 * Sliding (kinetic) friction of common dry materials. Friction belongs to a
 * pair of surfaces, so these are rough values against a similar surface. With
 * Babylon's default combine mode (minimum), the more slippery of two materials
 * decides the friction: rubber on ice slides like ice.
 */
export const Friction = {
  NONE: 0,
  ICE: 0.03,
  TEFLON: 0.04,
  WOOD: 0.3,
  PLASTIC: 0.35,
  GLASS: 0.4,
  STEEL: 0.5,
  STONE: 0.6,
  CONCRETE: 0.6,
  RUBBER: 0.8,
} as const;
