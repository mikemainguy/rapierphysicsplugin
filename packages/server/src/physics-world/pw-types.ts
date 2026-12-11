import type RAPIER from '@dimforge/rapier3d-compat';
import type { Logger } from '../logger.js';
import type { ManagedJoint } from '@rapierphysicsplugin/shared';

export interface CharacterControllerEntry {
  controller: RAPIER.KinematicCharacterController;
  colliderHandle: number;
  /** Last position reported for this character; the next report's delta from it is the intended movement. */
  lastTarget: { x: number; y: number; z: number };
  /** Gap between reported and actual position above which the character is teleported. */
  snapDistance: number;
}

export interface PhysicsWorldContext {
  rapier: typeof RAPIER;
  world: RAPIER.World;
  /** Density for shapes, in kg/m³ (Babylon Havok's default is 1000). */
  defaultDensity: number;
  /** Warn once when dynamic bodies this many times heavier than each other touch; false: never. */
  massRatioWarning: number | false;
  massRatioWarned: boolean;
  /** Warn once when touching bodies use combine modes Rapier can't follow as Babylon does. */
  materialWarnings: boolean;
  combineModeWarned: boolean;
  /** Bodies with explicit combine modes; bodies not listed use Babylon's defaults. */
  bodyCombineModes: Map<string, { friction?: number; restitution?: number }>;
  /** The fluid around everything (air), or null for a vacuum. */
  fluidMedium: import('@rapierphysicsplugin/shared').FluidSettings | null;
  /** Fluid regions by body id; kept even before the body exists, as messages may arrive first. */
  fluidRegions: Map<string, import('@rapierphysicsplugin/shared').FluidSettings>;
  /** Per-body fluid settings by body id. */
  fluidBodies: Map<string, import('@rapierphysicsplugin/shared').BodyFluidSettings>;
  /** Rigid-body handles given a force this step; their forces are cleared after it. */
  forcedBodies: Set<number>;
  /** Velocities of kinematic bodies, by rigid-body handle (see shared/kinematics.ts). */
  kinematicVelocities: import('@rapierphysicsplugin/shared').KinematicVelocities;
  bodyMap: Map<string, RAPIER.RigidBody>;
  colliderMap: Map<string, RAPIER.Collider[]>;
  /** Each collider's density, by body id and in colliderMap's order: what its mass comes from when no mass is given. */
  colliderDensities: Map<string, number[]>;
  colliderHandleToBodyId: Map<number, string>;
  constraintMap: Map<string, ManagedJoint>;
  activeCollisionPairs: Set<string>;
  eventQueue: RAPIER.EventQueue;
  characterControllerMap: Map<string, CharacterControllerEntry>;
  /**
   * Colliders created since the last step. Rapier's scene queries (and so the
   * character controller) only see a collider after a step, so queries and
   * character movement check these directly. Cleared after every step.
   */
  pendingColliders: Map<number, RAPIER.Collider>;
  logger: Logger;
}
