import type RAPIER from '@dimforge/rapier3d-compat';
import type {
  Observable,
  PhysicsBody,
  PhysicsShape,
  PhysicsConstraint,
  PhysicsMaterial,
  PhysicsShapeType,
  IPhysicsCollisionEvent,
  IBasePhysicsCollisionEvent,
} from '@babylonjs/core';
import type { Vector3, Quaternion } from '@babylonjs/core';
import type { Vec3, MassOverride, MassProps, ManagedJoint, KinematicVelocities } from '@rapierphysicsplugin/shared';
import { PhysicsConstraintAxisLimitMode, PhysicsConstraintMotorType } from '@babylonjs/core';

export interface AxisConfig {
  mode?: PhysicsConstraintAxisLimitMode;
  minLimit?: number;
  maxLimit?: number;
  friction?: number;
  motorType?: PhysicsConstraintMotorType;
  motorTarget?: number;
  motorMaxForce?: number;
}

export function v3toVec(v: Vector3): Vec3 {
  return { x: v.x, y: v.y, z: v.z };
}

/** Records that a new collider belongs to a body. */
export function trackCollider(state: RapierPluginState, collider: RAPIER.Collider, body: PhysicsBody): void {
  state.colliderHandleToBody.set(collider.handle, body);
  state.pendingColliders.set(collider.handle, collider);
}

/** Forgets a collider that is about to be removed. */
export function untrackCollider(state: RapierPluginState, collider: RAPIER.Collider): void {
  state.colliderHandleToBody.delete(collider.handle);
  state.pendingColliders.delete(collider.handle);
}

export interface ShapeRawData {
  vertices?: Float32Array;
  indices?: Uint32Array;
  heights?: Float32Array;
  nrows?: number;
  ncols?: number;
  sizeX?: number;
  sizeZ?: number;
}

export interface RapierPluginState {
  rapier: typeof RAPIER;
  world: RAPIER.World;
  /** Density for shapes with none set, in kg/m³. */
  defaultDensity: number;
  /** Warn once when dynamic bodies this many times heavier than each other touch; false: never. */
  massRatioWarning: number | false;
  massRatioWarned: boolean;
  /** Warn once about combine modes Rapier can't follow and about staticFriction. */
  materialWarnings: boolean;
  combineModeWarned: boolean;
  staticFrictionWarned: boolean;
  /** Warn once when a filter mask uses groups 16–31, which Rapier doesn't have. */
  filterMaskWarning: boolean;
  filterMaskWarned: boolean;
  /** The fluid around everything (air), or null for a vacuum. */
  fluidMedium: import('@rapierphysicsplugin/shared').FluidSettings | null;
  /** Trigger bodies that hold a fluid (water). */
  fluidRegions: Map<PhysicsBody, import('@rapierphysicsplugin/shared').FluidSettings>;
  /** Per-body fluid settings (drag coefficient, or false to opt out). */
  fluidBodies: Map<PhysicsBody, import('@rapierphysicsplugin/shared').BodyFluidSettings>;
  /** Rigid bodies given a force or torque this step; cleared after it (forces last one step). */
  forcedBodies: Set<number>;
  /** Velocities of ANIMATED bodies, by rigid-body handle (see shared/kinematics.ts). */
  kinematicVelocities: KinematicVelocities;
  /** The density each collider should have when its mass comes from its shape. */
  colliderDensity: Map<number, number>;
  /** Mass properties the user set, per rigid body (Havok keeps them per body instance). */
  userMassProps: WeakMap<RAPIER.RigidBody, MassOverride>;
  /** Shape-only and effective mass properties, per rigid body, as last applied. */
  massCache: WeakMap<RAPIER.RigidBody, { shape: MassProps; effective: MassProps }>;
  bodyToRigidBody: Map<PhysicsBody, RAPIER.RigidBody>;
  bodyToColliders: Map<PhysicsBody, RAPIER.Collider[]>;
  shapeToColliderDesc: Map<PhysicsShape, RAPIER.ColliderDesc>;
  shapeTypeMap: Map<PhysicsShape, PhysicsShapeType>;
  shapeMaterialMap: Map<PhysicsShape, PhysicsMaterial>;
  shapeDensityMap: Map<PhysicsShape, number>;
  shapeFilterMembership: Map<PhysicsShape, number>;
  shapeFilterCollide: Map<PhysicsShape, number>;
  shapeRawData: Map<PhysicsShape, ShapeRawData>;
  bodyCollisionObservables: Map<PhysicsBody, Observable<IPhysicsCollisionEvent>>;
  bodyCollisionEndedObservables: Map<PhysicsBody, Observable<IBasePhysicsCollisionEvent>>;
  /** The Rapier joint behind each constraint (rebuilt when Rapier needs it). */
  constraintToJoint: Map<PhysicsConstraint, ManagedJoint>;
  constraintBodies: Map<PhysicsConstraint, { body: PhysicsBody; childBody: PhysicsBody }>;
  constraintAxisState: Map<PhysicsConstraint, Map<number, AxisConfig>>;
  constraintDescriptors: Map<PhysicsConstraint, { body: PhysicsBody; childBody: PhysicsBody }>;
  collisionCallbackEnabled: Set<PhysicsBody>;
  collisionEndedCallbackEnabled: Set<PhysicsBody>;
  triggerShapes: Set<PhysicsShape>;
  bodyIdToPhysicsBody: Map<string, PhysicsBody>;
  bodyToId: Map<PhysicsBody, string>;
  bodyToShape: Map<PhysicsBody, PhysicsShape>;
  shapeToBody: Map<PhysicsShape, PhysicsBody>;
  compoundChildren: Map<PhysicsShape, Array<{ child: PhysicsShape; translation?: Vector3; rotation?: Quaternion; scale?: Vector3 }>>;
  bodyEventMask: Map<PhysicsBody, number>;
  colliderHandleToBody: Map<number, PhysicsBody>;
  /** Colliders created since the last step: Rapier's queries can't see them yet, so ours check them directly. */
  pendingColliders: Map<number, RAPIER.Collider>;
  bodyToInstanceRigidBodies: Map<PhysicsBody, RAPIER.RigidBody[]>;
  bodyToInstanceColliders: Map<PhysicsBody, RAPIER.Collider[][]>;
  activeCollisionPairs: Set<string>;
  onCollisionObservable: Observable<IPhysicsCollisionEvent>;
  onCollisionEndedObservable: Observable<IBasePhysicsCollisionEvent>;
  onTriggerCollisionObservable: Observable<IBasePhysicsCollisionEvent>;
}
