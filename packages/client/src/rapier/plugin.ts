import type RAPIER from '@dimforge/rapier3d-compat';
import {
  Vector3,
  Quaternion,
  Observable,
} from '@babylonjs/core';
import type {
  IPhysicsEnginePluginV2,
  PhysicsBody,
  PhysicsShape,
  PhysicsConstraint,
  PhysicsMassProperties,
  PhysicsMaterial,
  PhysicsShapeParameters,
  PhysicsRaycastResult,
  IRaycastQuery,
  IPhysicsCollisionEvent,
  IBasePhysicsCollisionEvent,
  ConstrainedBodyPair,
  BoundingBox,
} from '@babylonjs/core';
import type { IPhysicsShapeCastQuery } from '@babylonjs/core/Physics/physicsShapeCastQuery';
import type { IPhysicsShapeProximityCastQuery } from '@babylonjs/core/Physics/physicsShapeProximityCastQuery';
import type { IPhysicsPointProximityQuery } from '@babylonjs/core/Physics/physicsPointProximityQuery';
import type { ShapeCastResult } from '@babylonjs/core/Physics/shapeCastResult';
import type { ProximityCastResult } from '@babylonjs/core/Physics/proximityCastResult';
import type {
  PhysicsShapeType,
  PhysicsMotionType,
  PhysicsConstraintAxisLimitMode,
  PhysicsConstraintMotorType,
  PhysicsConstraintAxis,
} from '@babylonjs/core';
import type { Mesh, TransformNode, Nullable } from '@babylonjs/core';
import type {
  CollisionEventData,
  Vec3,
  Quat,
  ShapeDescriptor,
  ShapeCastResponse,
  ShapeProximityResponse,
  PointProximityResponse,
  MassOverride,
  MassProps,
} from '@rapierphysicsplugin/shared';
import { DEFAULT_DENSITY, DEFAULT_MASS_RATIO_WARNING } from '@rapierphysicsplugin/shared';
import type { FluidSettings, BodyFluidSettings } from '@rapierphysicsplugin/shared';
import { resetForces, wakeDynamicBodies, stepJoints, stepKinematicVelocities } from '@rapierphysicsplugin/shared';
import type { KinematicVelocities } from '@rapierphysicsplugin/shared';
import type { ManagedJoint } from '@rapierphysicsplugin/shared';
import * as fluidOps from './fluid-ops.js';
import type { FluidSettingsInput } from './fluid-ops.js';
import type { AxisConfig, ShapeRawData } from './types.js';

import { processCollisionEvents, injectCollisionEvents } from './collision-ops.js';
import * as bodyOps from './body-ops.js';
import * as shapeOps from './shape-ops.js';
import * as constraintOps from './constraint-ops.js';
import * as geometryOps from './geometry-ops.js';
import * as queryOps from './query-ops.js';
import * as massOps from './mass-ops.js';

export interface RapierPluginOptions {
  /**
   * Density of shapes with none set, in kg/m³. Defaults to 1000, as in
   * Babylon's Havok plugin (a 1 m box weighs 1000 kg). Set 1 for Rapier's own
   * default and the behaviour before 1.0.21. Only affects bodies without an
   * explicit mass, and how mass is shared between the parts of a container.
   * In networked mode, use the same value as the server's `defaultDensity`.
   */
  defaultDensity?: number;
  /**
   * When two dynamic bodies whose masses differ by at least this ratio first
   * touch, log one console warning: extreme ratios (e.g. steel resting on
   * feathers) can make the solver jitter. Default 1000; false turns it off.
   */
  massRatioWarning?: number | false;
  /**
   * Log one console warning when touching bodies use friction or restitution
   * combine modes that Rapier can't combine as Babylon does, and one when a
   * material sets staticFriction (Rapier has one friction coefficient).
   * Default true.
   */
  materialWarnings?: boolean;
  /**
   * Log one console warning when a collision filter mask uses groups 16–31.
   * Rapier has 16 groups where Babylon and Havok have 32, so those bits are
   * ignored. Default true.
   */
  filterMaskWarning?: boolean;
  /** The fluid around everything, e.g. { density: Density.AIR }; see setFluidMedium. Default: none (a vacuum). */
  fluidMedium?: FluidSettingsInput;
}

export class RapierPlugin implements IPhysicsEnginePluginV2 {
  public world: RAPIER.World;
  public name = 'RapierPlugin';
  public onCollisionObservable = new Observable<IPhysicsCollisionEvent>();
  public onCollisionEndedObservable = new Observable<IBasePhysicsCollisionEvent>();
  public onTriggerCollisionObservable = new Observable<IBasePhysicsCollisionEvent>();

  public rapier: typeof RAPIER;
  public defaultDensity: number;
  public massRatioWarning: number | false;
  public massRatioWarned = false;
  public materialWarnings: boolean;
  public combineModeWarned = false;
  public staticFrictionWarned = false;
  public filterMaskWarning: boolean;
  public filterMaskWarned = false;
  public fluidMedium: FluidSettings | null = null;
  public fluidRegions = new Map<PhysicsBody, FluidSettings>();
  public fluidBodies = new Map<PhysicsBody, BodyFluidSettings>();
  public forcedBodies = new Set<number>();
  public kinematicVelocities: KinematicVelocities = new Map();
  public colliderDensity = new Map<number, number>();
  public userMassProps = new WeakMap<RAPIER.RigidBody, MassOverride>();
  public massCache = new WeakMap<RAPIER.RigidBody, { shape: MassProps; effective: MassProps }>();
  public bodyToRigidBody = new Map<PhysicsBody, RAPIER.RigidBody>();
  public bodyToColliders = new Map<PhysicsBody, RAPIER.Collider[]>();
  public shapeToColliderDesc = new Map<PhysicsShape, RAPIER.ColliderDesc>();
  public shapeTypeMap = new Map<PhysicsShape, PhysicsShapeType>();
  public shapeMaterialMap = new Map<PhysicsShape, PhysicsMaterial>();
  public shapeDensityMap = new Map<PhysicsShape, number>();
  public shapeFilterMembership = new Map<PhysicsShape, number>();
  public shapeFilterCollide = new Map<PhysicsShape, number>();
  public bodyCollisionObservables = new Map<PhysicsBody, Observable<IPhysicsCollisionEvent>>();
  public bodyCollisionEndedObservables = new Map<PhysicsBody, Observable<IBasePhysicsCollisionEvent>>();
  public constraintToJoint = new Map<PhysicsConstraint, ManagedJoint>();
  public constraintBodies = new Map<PhysicsConstraint, { body: PhysicsBody; childBody: PhysicsBody }>();
  public constraintAxisState = new Map<PhysicsConstraint, Map<number, AxisConfig>>();
  public constraintDescriptors = new Map<PhysicsConstraint, { body: PhysicsBody; childBody: PhysicsBody }>();
  public collisionCallbackEnabled = new Set<PhysicsBody>();
  public collisionEndedCallbackEnabled = new Set<PhysicsBody>();
  public triggerShapes = new Set<PhysicsShape>();
  public bodyIdToPhysicsBody = new Map<string, PhysicsBody>();
  public bodyToId = new Map<PhysicsBody, string>();
  private maxLinearVelocity = 200;
  private maxAngularVelocity = 200;
  public simulationResetCallbacks: Array<() => void> = [];

  public bodyToShape = new Map<PhysicsBody, PhysicsShape>();
  public shapeToBody = new Map<PhysicsShape, PhysicsBody>();
  public compoundChildren = new Map<PhysicsShape, Array<{ child: PhysicsShape; translation?: Vector3; rotation?: Quaternion; scale?: Vector3 }>>();
  public bodyEventMask = new Map<PhysicsBody, number>();
  public eventQueue!: RAPIER.EventQueue;
  public colliderHandleToBody = new Map<number, PhysicsBody>();
  public pendingColliders = new Map<number, RAPIER.Collider>();
  public activeCollisionPairs = new Set<string>();
  public shapeRawData = new Map<PhysicsShape, ShapeRawData>();
  public bodyToInstanceRigidBodies = new Map<PhysicsBody, RAPIER.RigidBody[]>();
  public bodyToInstanceColliders = new Map<PhysicsBody, RAPIER.Collider[][]>();

  constructor(rapier: typeof RAPIER, gravity?: Vector3, options: RapierPluginOptions = {}) {
    this.rapier = rapier;
    this.defaultDensity = options.defaultDensity ?? DEFAULT_DENSITY;
    this.massRatioWarning = options.massRatioWarning ?? DEFAULT_MASS_RATIO_WARNING;
    this.materialWarnings = options.materialWarnings ?? true;
    this.filterMaskWarning = options.filterMaskWarning ?? true;
    if (options.fluidMedium) this.fluidMedium = fluidOps.toFluidSettings(options.fluidMedium);
    const g = gravity ?? new Vector3(0, -9.81, 0);
    this.world = new rapier.World(new rapier.Vector3(g.x, g.y, g.z));
    this.eventQueue = new rapier.EventQueue(false);
  }

  // --- Core ---

  getPluginVersion(): number { return 2; }

  setGravity(gravity: Vector3): void {
    this.world.gravity = new this.rapier.Vector3(gravity.x, gravity.y, gravity.z);
  }

  setTimeStep(timeStep: number): void { this.world.timestep = timeStep; }
  getTimeStep(): number { return this.world.timestep; }

  setVelocityLimits(maxLinearVelocity: number, maxAngularVelocity: number): void {
    this.maxLinearVelocity = maxLinearVelocity;
    this.maxAngularVelocity = maxAngularVelocity;
  }

  getMaxLinearVelocity(): number { return this.maxLinearVelocity; }
  getMaxAngularVelocity(): number { return this.maxAngularVelocity; }

  executeStep(_delta: number, bodies: Array<PhysicsBody>): void {
    // Pre-step: sync transform nodes → physics bodies
    for (const body of bodies) {
      if ((body as any).disablePreStep) continue;
      this.setPhysicsBodyTransformation(body, body.transformNode);
    }
    stepKinematicVelocities(this.world, this.kinematicVelocities);
    fluidOps.stepFluids(this);
    stepJoints(this.world);
    this.world.step(this.eventQueue);
    // The step has shown the new colliders to Rapier's queries.
    this.pendingColliders.clear();
    // Forces (applyForce, applyTorque, fluids) last one step, as in Babylon and Havok.
    resetForces(this.world, this.forcedBodies);
    processCollisionEvents(this, this.eventQueue);
    for (const body of bodies) {
      this.sync(body);
    }
  }

  // --- Body lifecycle ---

  initBody(body: PhysicsBody, motionType: PhysicsMotionType, position: Vector3, orientation: Quaternion): void {
    bodyOps.initBody(this, body, motionType, position, orientation);
  }

  initBodyInstances(body: PhysicsBody, motionType: PhysicsMotionType, mesh: Mesh): void {
    bodyOps.initBodyInstances(this, body, motionType, mesh);
  }

  updateBodyInstances(body: PhysicsBody, mesh: Mesh): void {
    bodyOps.updateBodyInstances(this, body, mesh);
  }

  removeBody(body: PhysicsBody): void { this.disposeBody(body); }
  disposeBody(body: PhysicsBody): void {
    fluidOps.forgetBody(this, body);
    bodyOps.disposeBody(this, body);
  }

  // --- Fluids (not part of Babylon's plugin interface) ---

  /**
   * Fills the world with a fluid, e.g. { density: Density.AIR }, so moving
   * bodies feel drag and a little buoyancy; `velocity` makes it a wind. null
   * (the default) is a vacuum.
   */
  setFluidMedium(settings: FluidSettingsInput | null): void {
    this.fluidMedium = settings ? fluidOps.toFluidSettings(settings) : null;
    wakeDynamicBodies(this.world);
  }

  getFluidMedium(): FluidSettings | null { return this.fluidMedium; }

  /**
   * Makes a trigger body hold a fluid, e.g. { density: Density.WATER }: bodies
   * inside it float or sink and feel its drag. The surface is the top of the
   * body's shape; `velocity` makes it a current. null makes it a plain trigger again.
   */
  setFluidRegion(body: PhysicsBody, settings: FluidSettingsInput | null): void {
    fluidOps.setFluidRegion(this, body, settings ? fluidOps.toFluidSettings(settings) : null);
    wakeDynamicBodies(this.world);
  }

  getFluidRegion(body: PhysicsBody): FluidSettings | null { return this.fluidRegions.get(body) ?? null; }

  /**
   * Per-body fluid settings: { dragCoefficient } replaces the one taken from
   * the shape; false keeps the body out of all fluids; null restores the defaults.
   */
  setFluidDrag(body: PhysicsBody, settings: BodyFluidSettings | null): void {
    if (settings === null) this.fluidBodies.delete(body);
    else this.fluidBodies.set(body, settings === false ? false : { ...settings });
    wakeDynamicBodies(this.world);
  }

  getFluidDrag(body: PhysicsBody): BodyFluidSettings | null { return this.fluidBodies.get(body) ?? null; }

  sync(body: PhysicsBody): void { bodyOps.syncBody(this, body); }
  syncTransform(body: PhysicsBody, transformNode: TransformNode): void { bodyOps.syncTransform(this, body, transformNode); }

  // --- Shape management ---

  initShape(shape: PhysicsShape, type: PhysicsShapeType, options: PhysicsShapeParameters): void {
    shapeOps.initShape(this, shape, type, options);
  }

  setShape(body: PhysicsBody, shape: Nullable<PhysicsShape>): void { shapeOps.setShape(this, body, shape); }
  getShape(body: PhysicsBody): Nullable<PhysicsShape> { return this.bodyToShape.get(body) ?? null; }
  getShapeType(shape: PhysicsShape): PhysicsShapeType { return this.shapeTypeMap.get(shape) as PhysicsShapeType; }
  disposeShape(shape: PhysicsShape): void { shapeOps.disposeShape(this, shape); }

  // --- Shape filtering ---

  setShapeFilterMembershipMask(shape: PhysicsShape, membershipMask: number): void { shapeOps.setShapeFilterMembershipMask(this, shape, membershipMask); }
  getShapeFilterMembershipMask(shape: PhysicsShape): number { return shapeOps.getShapeFilterMembershipMask(this, shape); }
  setShapeFilterCollideMask(shape: PhysicsShape, collideMask: number): void { shapeOps.setShapeFilterCollideMask(this, shape, collideMask); }
  getShapeFilterCollideMask(shape: PhysicsShape): number { return shapeOps.getShapeFilterCollideMask(this, shape); }

  // --- Shape material ---

  setMaterial(shape: PhysicsShape, material: PhysicsMaterial): void { shapeOps.setMaterial(this, shape, material); }
  getMaterial(shape: PhysicsShape): PhysicsMaterial { return shapeOps.getMaterial(this, shape); }
  setDensity(shape: PhysicsShape, density: number): void { shapeOps.setDensity(this, shape, density); }
  getDensity(shape: PhysicsShape): number { return shapeOps.getDensity(this, shape); }

  // --- Compound shapes ---

  addChild(shape: PhysicsShape, newChild: PhysicsShape, translation?: Vector3, rotation?: Quaternion, scale?: Vector3): void {
    shapeOps.addChild(this, shape, newChild, translation, rotation, scale);
  }
  removeChild(shape: PhysicsShape, childIndex: number): void { shapeOps.removeChild(this, shape, childIndex); }
  getNumChildren(shape: PhysicsShape): number { return shapeOps.getNumChildren(this, shape); }

  // --- Bounding box ---

  getBoundingBox(shape: PhysicsShape): BoundingBox { return shapeOps.getBoundingBox(this, shape); }
  getBodyBoundingBox(body: PhysicsBody): BoundingBox { return shapeOps.getBodyBoundingBox(this, body); }

  // --- Triggers & collision callbacks ---

  setTrigger(shape: PhysicsShape, isTrigger: boolean): void { shapeOps.setTrigger(this, shape, isTrigger); }

  setCollisionCallbackEnabled(body: PhysicsBody, enabled: boolean, instanceIndex?: number): void {
    if (enabled) { this.collisionCallbackEnabled.add(body); } else { this.collisionCallbackEnabled.delete(body); }
  }

  setCollisionEndedCallbackEnabled(body: PhysicsBody, enabled: boolean, instanceIndex?: number): void {
    if (enabled) { this.collisionEndedCallbackEnabled.add(body); } else { this.collisionEndedCallbackEnabled.delete(body); }
  }

  // --- Event mask ---

  setEventMask(body: PhysicsBody, eventMask: number, instanceIndex?: number): void { this.bodyEventMask.set(body, eventMask); }
  getEventMask(body: PhysicsBody, instanceIndex?: number): number { return this.bodyEventMask.get(body) ?? 0; }

  // --- Motion type ---

  setMotionType(body: PhysicsBody, motionType: PhysicsMotionType, instanceIndex?: number): void { bodyOps.setMotionType(this, body, motionType, instanceIndex); }
  getMotionType(body: PhysicsBody, instanceIndex?: number): PhysicsMotionType { return bodyOps.getMotionType(this, body, instanceIndex); }

  // --- Mass properties ---

  computeMassProperties(body: PhysicsBody, instanceIndex?: number): PhysicsMassProperties { return massOps.computeMassProperties(this, body, instanceIndex); }
  setMassProperties(body: PhysicsBody, massProps: PhysicsMassProperties, instanceIndex?: number): void { massOps.setMassProperties(this, body, massProps, instanceIndex); }
  getMassProperties(body: PhysicsBody, instanceIndex?: number): PhysicsMassProperties { return massOps.getMassProperties(this, body, instanceIndex); }

  // --- Damping ---

  setLinearDamping(body: PhysicsBody, damping: number, instanceIndex?: number): void { bodyOps.setLinearDamping(this, body, damping, instanceIndex); }
  getLinearDamping(body: PhysicsBody, instanceIndex?: number): number { return bodyOps.getLinearDamping(this, body, instanceIndex); }
  setAngularDamping(body: PhysicsBody, damping: number, instanceIndex?: number): void { bodyOps.setAngularDamping(this, body, damping, instanceIndex); }
  getAngularDamping(body: PhysicsBody, instanceIndex?: number): number { return bodyOps.getAngularDamping(this, body, instanceIndex); }

  // --- Velocity ---

  setLinearVelocity(body: PhysicsBody, linVel: Vector3, instanceIndex?: number): void { bodyOps.setLinearVelocity(this, body, linVel, instanceIndex); }
  getLinearVelocityToRef(body: PhysicsBody, linVel: Vector3, instanceIndex?: number): void { bodyOps.getLinearVelocityToRef(this, body, linVel, instanceIndex); }
  setAngularVelocity(body: PhysicsBody, angVel: Vector3, instanceIndex?: number): void { bodyOps.setAngularVelocity(this, body, angVel, instanceIndex); }
  getAngularVelocityToRef(body: PhysicsBody, angVel: Vector3, instanceIndex?: number): void { bodyOps.getAngularVelocityToRef(this, body, angVel, instanceIndex); }

  // --- Forces & impulses ---

  applyImpulse(body: PhysicsBody, impulse: Vector3, location?: Vector3, instanceIndex?: number): void { bodyOps.applyImpulse(this, body, impulse, location, instanceIndex); }
  applyAngularImpulse(body: PhysicsBody, angularImpulse: Vector3, instanceIndex?: number): void { bodyOps.applyAngularImpulse(this, body, angularImpulse, instanceIndex); }
  applyForce(body: PhysicsBody, force: Vector3, location: Vector3, instanceIndex?: number): void { bodyOps.applyForce(this, body, force, location, instanceIndex); }
  applyTorque(body: PhysicsBody, torque: Vector3, instanceIndex?: number): void { bodyOps.applyTorque(this, body, torque, instanceIndex); }

  // --- Gravity factor ---

  setGravityFactor(body: PhysicsBody, factor: number, instanceIndex?: number): void { bodyOps.setGravityFactor(this, body, factor, instanceIndex); }
  getGravityFactor(body: PhysicsBody, instanceIndex?: number): number { return bodyOps.getGravityFactor(this, body, instanceIndex); }

  // --- Target transform (kinematic) ---

  setTargetTransform(body: PhysicsBody, position: Vector3, rotation: Quaternion, instanceIndex?: number): void {
    bodyOps.setTargetTransform(this, body, position, rotation, instanceIndex);
  }

  // --- Pre-step transform sync ---

  setPhysicsBodyTransformation(body: PhysicsBody, node: TransformNode): void {
    bodyOps.setPhysicsBodyTransformation(this, body, node);
  }

  // --- Activation control ---

  setActivationControl(body: PhysicsBody, controlMode: number): void {
    bodyOps.setActivationControl(this, body, controlMode);
  }

  // --- Body geometry ---

  getBodyGeometry(body: PhysicsBody): { positions: Float32Array; indices: Uint32Array } | {} {
    return geometryOps.getBodyGeometry(this, body);
  }

  // --- Constraints ---

  initConstraint(constraint: PhysicsConstraint, body: PhysicsBody, childBody: PhysicsBody): void {
    constraintOps.initConstraint(this, constraint, body, childBody);
  }

  addConstraint(body: PhysicsBody, childBody: PhysicsBody, constraint: PhysicsConstraint, instanceIndex?: number, childInstanceIndex?: number): void {
    if (!this.constraintToJoint.has(constraint)) {
      constraintOps.initConstraint(this, constraint, body, childBody, instanceIndex, childInstanceIndex);
    }
  }

  disposeConstraint(constraint: PhysicsConstraint): void { constraintOps.disposeConstraint(this, constraint); }
  setEnabled(constraint: PhysicsConstraint, isEnabled: boolean): void { constraintOps.setEnabled(this, constraint, isEnabled); }
  getEnabled(constraint: PhysicsConstraint): boolean { return constraintOps.getEnabled(this, constraint); }
  setCollisionsEnabled(constraint: PhysicsConstraint, isEnabled: boolean): void { constraintOps.setCollisionsEnabled(this, constraint, isEnabled); }
  getCollisionsEnabled(constraint: PhysicsConstraint): boolean { return constraintOps.getCollisionsEnabled(this, constraint); }

  setAxisFriction(constraint: PhysicsConstraint, axis: PhysicsConstraintAxis, friction: number): void { constraintOps.setAxisFriction(this, constraint, axis, friction); }
  getAxisFriction(constraint: PhysicsConstraint, axis: PhysicsConstraintAxis): Nullable<number> { return constraintOps.getAxisFriction(this, constraint, axis); }
  setAxisMode(constraint: PhysicsConstraint, axis: PhysicsConstraintAxis, limitMode: PhysicsConstraintAxisLimitMode): void { constraintOps.setAxisMode(this, constraint, axis, limitMode); }
  getAxisMode(constraint: PhysicsConstraint, axis: PhysicsConstraintAxis): Nullable<PhysicsConstraintAxisLimitMode> { return constraintOps.getAxisMode(this, constraint, axis); }
  setAxisMinLimit(constraint: PhysicsConstraint, axis: PhysicsConstraintAxis, minLimit: number): void { constraintOps.setAxisMinLimit(this, constraint, axis, minLimit); }
  getAxisMinLimit(constraint: PhysicsConstraint, axis: PhysicsConstraintAxis): Nullable<number> { return constraintOps.getAxisMinLimit(this, constraint, axis); }
  setAxisMaxLimit(constraint: PhysicsConstraint, axis: PhysicsConstraintAxis, limit: number): void { constraintOps.setAxisMaxLimit(this, constraint, axis, limit); }
  getAxisMaxLimit(constraint: PhysicsConstraint, axis: PhysicsConstraintAxis): Nullable<number> { return constraintOps.getAxisMaxLimit(this, constraint, axis); }
  setAxisMotorType(constraint: PhysicsConstraint, axis: PhysicsConstraintAxis, motorType: PhysicsConstraintMotorType): void { constraintOps.setAxisMotorType(this, constraint, axis, motorType); }
  getAxisMotorType(constraint: PhysicsConstraint, axis: PhysicsConstraintAxis): Nullable<PhysicsConstraintMotorType> { return constraintOps.getAxisMotorType(this, constraint, axis); }
  setAxisMotorTarget(constraint: PhysicsConstraint, axis: PhysicsConstraintAxis, target: number): void { constraintOps.setAxisMotorTarget(this, constraint, axis, target); }
  getAxisMotorTarget(constraint: PhysicsConstraint, axis: PhysicsConstraintAxis): Nullable<number> { return constraintOps.getAxisMotorTarget(this, constraint, axis); }
  setAxisMotorMaxForce(constraint: PhysicsConstraint, axis: PhysicsConstraintAxis, maxForce: number): void { constraintOps.setAxisMotorMaxForce(this, constraint, axis, maxForce); }
  getAxisMotorMaxForce(constraint: PhysicsConstraint, axis: PhysicsConstraintAxis): Nullable<number> { return constraintOps.getAxisMotorMaxForce(this, constraint, axis); }

  getBodiesUsingConstraint(constraint: PhysicsConstraint): ConstrainedBodyPair[] { return constraintOps.getBodiesUsingConstraint(this, constraint); }

  // --- Collision observables ---

  getCollisionObservable(body: PhysicsBody, instanceIndex?: number): Observable<IPhysicsCollisionEvent> {
    let obs = this.bodyCollisionObservables.get(body);
    if (!obs) {
      obs = new Observable<IPhysicsCollisionEvent>();
      this.bodyCollisionObservables.set(body, obs);
    }
    return obs;
  }

  getCollisionEndedObservable(body: PhysicsBody, instanceIndex?: number): Observable<IBasePhysicsCollisionEvent> {
    let obs = this.bodyCollisionEndedObservables.get(body);
    if (!obs) {
      obs = new Observable<IBasePhysicsCollisionEvent>();
      this.bodyCollisionEndedObservables.set(body, obs);
    }
    return obs;
  }

  // --- Raycast ---

  raycast(from: Vector3, to: Vector3, result: PhysicsRaycastResult | Array<PhysicsRaycastResult>, query?: IRaycastQuery): void {
    queryOps.raycast(this, from, to, result, query);
  }

  // --- Shape casting & proximity ---

  shapeCast(query: IPhysicsShapeCastQuery, inputShapeResult: ShapeCastResult, hitShapeResult: ShapeCastResult): void {
    queryOps.shapeCast(this, query, inputShapeResult, hitShapeResult);
  }

  shapeProximity(query: IPhysicsShapeProximityCastQuery, inputShapeResult: ProximityCastResult, hitShapeResult: ProximityCastResult): void {
    queryOps.shapeProximity(this, query, inputShapeResult, hitShapeResult);
  }

  pointProximity(query: IPhysicsPointProximityQuery, result: ProximityCastResult): void {
    queryOps.pointProximity(this, query, result);
  }

  // --- Dispose ---

  dispose(): void {
    this.eventQueue.free();
    this.world.free();
    this.bodyToRigidBody.clear();
    this.bodyToColliders.clear();
    this.shapeToColliderDesc.clear();
    this.shapeTypeMap.clear();
    this.constraintToJoint.clear();
    this.constraintBodies.clear();
    this.constraintAxisState.clear();
    this.constraintDescriptors.clear();
    this.collisionCallbackEnabled.clear();
    this.collisionEndedCallbackEnabled.clear();
    this.triggerShapes.clear();
    this.bodyIdToPhysicsBody.clear();
    this.bodyToId.clear();
    this.bodyToShape.clear();
    this.shapeToBody.clear();
    this.compoundChildren.clear();
    this.bodyEventMask.clear();
    this.colliderHandleToBody.clear();
    this.pendingColliders.clear();
    this.activeCollisionPairs.clear();
    this.shapeFilterMembership.clear();
    this.shapeFilterCollide.clear();
    this.shapeRawData.clear();
    this.bodyToInstanceRigidBodies.clear();
    this.bodyToInstanceColliders.clear();
  }

  // --- Rapier-specific helpers for sync module ---

  getRigidBody(body: PhysicsBody): RAPIER.RigidBody | undefined {
    return this.bodyToRigidBody.get(body);
  }

  setBodyTranslation(body: PhysicsBody, position: Vector3): void {
    const rb = this.bodyToRigidBody.get(body);
    if (rb) {
      rb.setTranslation(new this.rapier.Vector3(position.x, position.y, position.z), true);
    }
  }

  setBodyRotation(body: PhysicsBody, rotation: Quaternion): void {
    const rb = this.bodyToRigidBody.get(body);
    if (rb) {
      rb.setRotation(new this.rapier.Quaternion(rotation.x, rotation.y, rotation.z, rotation.w), true);
    }
  }

  // --- Server collision event injection ---

  registerBodyId(bodyId: string, body: PhysicsBody): void {
    this.bodyIdToPhysicsBody.set(bodyId, body);
    this.bodyToId.set(body, bodyId);
  }

  unregisterBodyId(bodyId: string): void {
    const body = this.bodyIdToPhysicsBody.get(bodyId);
    if (body) this.bodyToId.delete(body);
    this.bodyIdToPhysicsBody.delete(bodyId);
  }

  getBodyId(body: PhysicsBody): string | undefined {
    return this.bodyToId.get(body);
  }

  getBodyById(id: string): PhysicsBody | undefined {
    return this.bodyIdToPhysicsBody.get(id);
  }

  injectCollisionEvents(events: CollisionEventData[]): void {
    injectCollisionEvents(this, events);
  }

  // --- Async query methods (local implementations, match NetworkedRapierPlugin signatures) ---

  async shapeCastAsync(
    shape: ShapeDescriptor, startPosition: Vec3, endPosition: Vec3,
    rotation: Quat, ignoreBodyId?: string,
  ): Promise<ShapeCastResponse & { hitBody?: PhysicsBody }> {
    return queryOps.shapeCastLocal(this, shape, startPosition, endPosition, rotation, ignoreBodyId);
  }

  async shapeProximityAsync(
    shape: ShapeDescriptor, position: Vec3, rotation: Quat,
    maxDistance: number, ignoreBodyId?: string,
  ): Promise<ShapeProximityResponse & { hitBody?: PhysicsBody }> {
    return queryOps.shapeProximityLocal(this, shape, position, rotation, maxDistance, ignoreBodyId);
  }

  async pointProximityAsync(
    position: Vec3, maxDistance: number, ignoreBodyId?: string,
  ): Promise<PointProximityResponse & { hitBody?: PhysicsBody }> {
    return queryOps.pointProximityLocal(this, position, maxDistance, ignoreBodyId);
  }

  // --- Lifecycle stubs (match NetworkedRapierPlugin API) ---

  startSimulation(): void { /* no-op: local always runs */ }

  get simulationRunning(): boolean { return true; }

  onSimulationReset(callback: () => void): void {
    this.simulationResetCallbacks.push(callback);
  }

  resetSimulation(): void {
    for (const cb of this.simulationResetCallbacks) cb();
  }

  // --- Diagnostic stubs (match NetworkedRapierPlugin API) ---

  get totalBodyCount(): number { return this.bodyToRigidBody.size; }

  getClientId(): string | null { return null; }

  get bytesSent(): number { return 0; }

  get bytesReceived(): number { return 0; }
}
