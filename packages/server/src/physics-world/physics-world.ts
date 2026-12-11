import type RAPIER from '@dimforge/rapier3d-compat';
import { defaultLogger, type Logger } from '../logger.js';
import type {
  BodyDescriptor,
  BodyUpdates,
  BodyState,
  FluidSettings,
  BodyFluidSettings,
  CollisionEventData,
  ConstraintDescriptor,
  ConstraintUpdates,
  Vec3,
  Quat,
  InputAction,
  ShapeCastRequest,
  ShapeCastResponse,
  ShapeProximityRequest,
  ShapeProximityResponse,
  PointProximityRequest,
  PointProximityResponse,
} from '@rapierphysicsplugin/shared';
import { FIXED_TIMESTEP, DEFAULT_DENSITY, DEFAULT_MASS_RATIO_WARNING, wakeDynamicBodies } from '@rapierphysicsplugin/shared';
import type { PhysicsWorldContext } from './pw-types.js';
import {
  addBody as addBodyFn,
  removeBody as removeBodyFn,
  updateBody as updateBodyFn,
  applyForce as applyForceFn,
  applyImpulse as applyImpulseFn,
  setBodyVelocity as setBodyVelocityFn,
  setBodyDamping as setBodyDampingFn,
  setBodyPosition as setBodyPositionFn,
  setBodyRotation as setBodyRotationFn,
} from './pw-body-ops.js';
import { applyInput as applyInputFn } from './pw-input.js';
import {
  addConstraint as addConstraintFn,
  removeConstraint as removeConstraintFn,
  updateConstraint as updateConstraintFn,
  hasConstraint as hasConstraintFn,
} from './pw-constraints.js';
import { stepWorld } from './pw-collisions.js';
import {
  getSnapshot as getSnapshotFn,
  getBodyState as getBodyStateFn,
  isBodySleeping as isBodySleepingFn,
  loadState as loadStateFn,
  resetWorld,
  hasBody as hasBodyFn,
  getBodyCount,
} from './pw-state.js';
import { shapeCast as shapeCastFn, shapeProximity as shapeProximityFn, pointProximity as pointProximityFn } from './pw-queries.js';

export interface PhysicsWorldOptions {
  /**
   * Density of shapes, in kg/m³, used for bodies whose descriptor has no mass.
   * Defaults to 1000, as in Babylon's Havok plugin. Must match the clients'.
   */
  defaultDensity?: number;
  /**
   * Log one warning when two dynamic bodies whose masses differ by at least
   * this ratio first touch; extreme ratios can make the solver jitter.
   * Default 1000; false turns it off.
   */
  massRatioWarning?: number | false;
  /**
   * Log one warning when two touching bodies use friction or restitution
   * combine modes that Rapier can't combine as Babylon does. Default true.
   */
  materialWarnings?: boolean;
  /** The fluid around everything, e.g. { density: Density.AIR }. Default: none (a vacuum). */
  fluidMedium?: FluidSettings;
}

export class PhysicsWorld {
  private ctx: PhysicsWorldContext;

  constructor(
    rapier: typeof RAPIER,
    gravity: Vec3 = { x: 0, y: -9.81, z: 0 },
    logger: Logger = defaultLogger,
    options: PhysicsWorldOptions = {},
  ) {
    const world = new rapier.World({ x: gravity.x, y: gravity.y, z: gravity.z });
    world.timestep = FIXED_TIMESTEP;

    this.ctx = {
      rapier,
      world,
      defaultDensity: options.defaultDensity ?? DEFAULT_DENSITY,
      massRatioWarning: options.massRatioWarning ?? DEFAULT_MASS_RATIO_WARNING,
      massRatioWarned: false,
      materialWarnings: options.materialWarnings ?? true,
      combineModeWarned: false,
      bodyCombineModes: new Map(),
      colliderDensities: new Map(),
      fluidMedium: options.fluidMedium ?? null,
      fluidRegions: new Map(),
      fluidBodies: new Map(),
      forcedBodies: new Set(),
      kinematicVelocities: new Map(),
      bodyMap: new Map(),
      colliderMap: new Map(),
      colliderHandleToBodyId: new Map(),
      constraintMap: new Map(),
      activeCollisionPairs: new Set(),
      eventQueue: new rapier.EventQueue(true),
      characterControllerMap: new Map(),
      pendingColliders: new Map(),
      logger,
    };
  }

  // --- Body operations ---

  addBody(descriptor: BodyDescriptor): string { return addBodyFn(this.ctx, descriptor); }
  removeBody(id: string): void { removeBodyFn(this.ctx, id); }
  /** Changes a body's trigger flag or filter masks; false if there is no such body. */
  updateBody(id: string, updates: BodyUpdates): boolean { return updateBodyFn(this.ctx, id, updates); }
  applyForce(id: string, force: Vec3, point?: Vec3): void { applyForceFn(this.ctx, id, force, point); }
  applyImpulse(id: string, impulse: Vec3, point?: Vec3): void { applyImpulseFn(this.ctx, id, impulse, point); }
  /** A kinematic body keeps moving at this velocity, as an ANIMATED body does in Havok. */
  setBodyVelocity(id: string, linVel: Vec3, angVel?: Vec3): void { setBodyVelocityFn(this.ctx, id, linVel, angVel); }
  /** Linear and/or angular damping, per second; a part left undefined is unchanged. */
  setBodyDamping(id: string, linearDamping?: number, angularDamping?: number): void { setBodyDampingFn(this.ctx, id, linearDamping, angularDamping); }
  setBodyPosition(id: string, position: Vec3): void { setBodyPositionFn(this.ctx, id, position); }
  setBodyRotation(id: string, rotation: Quat): void { setBodyRotationFn(this.ctx, id, rotation); }

  // --- Fluids ---

  /** The fluid around everything (air, with an optional wind), or null for a vacuum. */
  setFluidMedium(settings: FluidSettings | null): void {
    this.ctx.fluidMedium = settings;
    wakeDynamicBodies(this.ctx.world);
  }
  getFluidMedium(): FluidSettings | null { return this.ctx.fluidMedium; }
  /** Makes a trigger body hold a fluid (water); null removes it. The body may be added later. */
  setFluidRegion(id: string, settings: FluidSettings | null): void {
    if (settings) this.ctx.fluidRegions.set(id, settings);
    else this.ctx.fluidRegions.delete(id);
    wakeDynamicBodies(this.ctx.world);
  }
  /** Per-body fluid settings ({ dragCoefficient } or false to opt out); null restores the defaults. */
  setFluidDrag(id: string, settings: BodyFluidSettings | null): void {
    if (settings === null) this.ctx.fluidBodies.delete(id);
    else this.ctx.fluidBodies.set(id, settings);
    wakeDynamicBodies(this.ctx.world);
  }

  // --- Input ---

  applyInput(action: InputAction): void { applyInputFn(this.ctx, action); }

  // --- Constraints ---

  addConstraint(descriptor: ConstraintDescriptor): string { return addConstraintFn(this.ctx, descriptor); }
  removeConstraint(id: string): void { removeConstraintFn(this.ctx, id); }
  updateConstraint(id: string, updates: ConstraintUpdates): void { updateConstraintFn(this.ctx, id, updates); }
  hasConstraint(id: string): boolean { return hasConstraintFn(this.ctx, id); }

  // --- Simulation step ---

  step(): CollisionEventData[] { return stepWorld(this.ctx); }

  // --- State ---

  getSnapshot(skipSleeping = false): BodyState[] { return getSnapshotFn(this.ctx, skipSleeping); }
  getBodyState(id: string): BodyState | null { return getBodyStateFn(this.ctx, id); }
  isBodySleeping(id: string): boolean { return isBodySleepingFn(this.ctx, id); }
  loadState(bodies: BodyDescriptor[]): void { loadStateFn(this.ctx, bodies); }
  reset(bodies: BodyDescriptor[], constraints?: ConstraintDescriptor[]): void { resetWorld(this.ctx, bodies, constraints); }
  hasBody(id: string): boolean { return hasBodyFn(this.ctx, id); }
  get bodyCount(): number { return getBodyCount(this.ctx); }

  // --- Shape queries ---

  shapeCast(request: ShapeCastRequest): ShapeCastResponse { return shapeCastFn(this.ctx, request); }
  shapeProximity(request: ShapeProximityRequest): ShapeProximityResponse { return shapeProximityFn(this.ctx, request); }
  pointProximity(request: PointProximityRequest): PointProximityResponse { return pointProximityFn(this.ctx, request); }

  // --- Lifecycle ---

  destroy(): void {
    for (const [, entry] of this.ctx.characterControllerMap) {
      this.ctx.world.removeCharacterController(entry.controller);
    }
    this.ctx.characterControllerMap.clear();
    this.ctx.pendingColliders.clear();
    this.ctx.constraintMap.clear();
    this.ctx.activeCollisionPairs.clear();
    this.ctx.eventQueue.free();
    this.ctx.world.free();
    this.ctx.bodyMap.clear();
    this.ctx.colliderMap.clear();
    this.ctx.colliderHandleToBodyId.clear();
  }
}
