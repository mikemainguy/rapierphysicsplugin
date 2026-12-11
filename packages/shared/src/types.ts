export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

// Field mask bits for delta state updates
export const FIELD_POSITION = 0x01;
export const FIELD_ROTATION = 0x02;
export const FIELD_LIN_VEL  = 0x04;
export const FIELD_ANG_VEL  = 0x08;
export const FIELD_ALL      = 0x0F;

export interface BodyState {
  id: string;
  position: Vec3;
  rotation: Quat;
  linVel: Vec3;
  angVel: Vec3;
  /** Present in delta updates — indicates which field groups were transmitted */
  fieldMask?: number;
}

export type ShapeType = 'box' | 'sphere' | 'capsule' | 'mesh' | 'cylinder' | 'convex_hull' | 'heightfield' | 'container';

export type MotionType = 'dynamic' | 'static' | 'kinematic';

export interface BoxShapeParams {
  halfExtents: Vec3;
}

export interface SphereShapeParams {
  radius: number;
}

export interface CapsuleShapeParams {
  halfHeight: number;
  radius: number;
}

export interface MeshShapeParams {
  vertices: Float32Array;
  indices: Uint32Array;
}

export interface CylinderShapeParams {
  halfHeight: number;
  radius: number;
}

export interface ConvexHullShapeParams {
  vertices: Float32Array;
}

export interface HeightfieldShapeParams {
  heights: Float32Array;
  numSamplesX: number;
  numSamplesZ: number;
  sizeX: number;
  sizeZ: number;
}

export interface ContainerChildShape {
  shape: ShapeDescriptor;
  translation?: Vec3;
  rotation?: Quat;
}

export interface ContainerShapeParams {
  children: ContainerChildShape[];
}

export interface ShapeDescriptor {
  type: ShapeType;
  params: BoxShapeParams | SphereShapeParams | CapsuleShapeParams | MeshShapeParams
    | CylinderShapeParams | ConvexHullShapeParams | HeightfieldShapeParams | ContainerShapeParams;
  /**
   * Density in kg/m³. For a container's part, it weights that part within the
   * body (centre of mass, inertia); a part without one uses the container's,
   * then the server's default. Absent from clients before 1.0.21.
   */
  density?: number;
}

export interface CharacterControllerConfig {
  keepDistance: number;
  characterMass: number;
  /**
   * Server-side only. The server moves the character by the change between
   * successive reported positions, so a character blocked on the server falls
   * behind the client. When that gap exceeds this distance (metres), the server
   * teleports the character to the reported position without applying impulses.
   * Defaults to DEFAULT_CC_SNAP_DISTANCE (0.5).
   */
  snapDistance?: number;
}

/** What can be changed on a body after it was added (the UPDATE_BODY message). Unset fields keep their value. */
export interface BodyUpdates {
  isTrigger?: boolean;
  filterMembershipMask?: number;
  filterCollideMask?: number;
  /**
   * A new material, as Babylon's shape.material: friction and restitution keep
   * their value when unset, and unset combine modes go back to the defaults
   * (friction: minimum, restitution: maximum).
   */
  material?: { friction?: number; restitution?: number; frictionCombine?: number; restitutionCombine?: number };
  /**
   * New mass properties, replacing any set before (as Babylon's
   * setMassProperties): a field left out comes from the shape and its density.
   * Inertia is per unit of mass. Applies to dynamic bodies.
   */
  massProperties?: { mass?: number; centerOfMass?: Vec3; inertia?: Vec3; inertiaOrientation?: Quat };
}

export interface BodyDescriptor {
  id: string;
  shape: ShapeDescriptor;
  motionType: MotionType;
  position: Vec3;
  rotation: Quat;
  /** Overrides the mass computed from the shape (dynamic bodies). */
  mass?: number;
  /** Overrides the centre of mass computed from the shape, in body space. */
  centerOfMass?: Vec3;
  /** Overrides the principal inertia, per unit of mass (Babylon's convention). */
  inertia?: Vec3;
  /** Overrides the orientation of the principal inertia axes. */
  inertiaOrientation?: Quat;
  /** Linear damping, per second. Default 0. */
  linearDamping?: number;
  /** Angular damping, per second. Default 0.1, as in Babylon's Havok plugin. */
  angularDamping?: number;
  restitution?: number;
  friction?: number;
  /** How friction combines with the other body's (CombineMode); default minimum. */
  frictionCombine?: number;
  /** How restitution combines with the other body's (CombineMode); default maximum. */
  restitutionCombine?: number;
  isTrigger?: boolean;
  /**
   * Collision filter masks, as Babylon's shape.filterMembershipMask and
   * filterCollideMask: the groups the body is in, and the groups it collides
   * with. Bits 0–15 are used. Default: every group. Absent from clients before 1.0.24.
   */
  filterMembershipMask?: number;
  filterCollideMask?: number;
  characterController?: CharacterControllerConfig;
  /**
   * Optional owner client ID. When set, the body is automatically removed from
   * the room when the owning client disconnects.
   *
   * - From **client code** (BabylonJS plugin): set `mesh.metadata = { owned: true }`
   *   before creating the `PhysicsAggregate`. The plugin sends an ownership request
   *   to the server, which stamps the real client ID.
   * - From **SyncClient**: call `syncClient.addBody(descriptor, { owned: true })`.
   * - From **server game code**: set `ownerId` to a client ID directly on the descriptor.
   *
   * Bodies without `ownerId` persist until explicitly removed — they are never
   * auto-cleaned on disconnect.
   */
  ownerId?: string;
}

export type CollisionEventType =
  | 'COLLISION_STARTED'
  | 'COLLISION_CONTINUED'
  | 'COLLISION_FINISHED'
  | 'TRIGGER_ENTERED'
  | 'TRIGGER_EXITED';

/**
 * A collision or trigger event, seen from body A (Havok's convention): `point`
 * is on A in world space, `normal` points from A toward B, and `distance` is
 * the signed separation along it (negative when penetrating). A body that can
 * move is A when the other is static.
 */
export interface CollisionEventData {
  bodyIdA: string;
  bodyIdB: string;
  type: CollisionEventType;
  point: Vec3 | null;
  normal: Vec3 | null;
  impulse: number;
  /** Signed separation along `normal`. Absent from servers before 1.0.21. */
  distance?: number;
}

export interface RoomSnapshot {
  tick: number;
  timestamp: number;
  bodies: BodyState[];
}

export type InputActionType =
  | 'applyForce'
  | 'applyImpulse'
  | 'applyAngularImpulse'
  | 'setVelocity'
  | 'setAngularVelocity'
  | 'applyTorque'
  | 'setPosition'
  | 'setRotation'
  | 'setDamping';

export interface InputAction {
  type: InputActionType;
  bodyId: string;
  data: {
    force?: Vec3;
    impulse?: Vec3;
    angImpulse?: Vec3;
    torque?: Vec3;
    linVel?: Vec3;
    angVel?: Vec3;
    position?: Vec3;
    rotation?: Quat;
    point?: Vec3;
    /** setDamping: either or both. */
    linearDamping?: number;
    angularDamping?: number;
  };
}

export interface ClientInput {
  tick: number;
  sequenceNum: number;
  actions: InputAction[];
}

// --- Constraint update types ---

export interface ConstraintUpdates {
  enabled?: boolean;
  collisionsEnabled?: boolean;
  axisUpdates?: Array<{
    axis: number;
    mode?: number;
    minLimit?: number;
    maxLimit?: number;
    friction?: number;
    motorType?: number;
    motorTarget?: number;
    motorMaxForce?: number;
    stiffness?: number;
    damping?: number;
  }>;
}

// --- Constraint types ---

export type ConstraintType =
  | 'ball_and_socket'
  | 'distance'
  | 'hinge'
  | 'slider'
  | 'lock'
  | 'prismatic'
  | 'six_dof'
  | 'spring';

// --- Shape query types ---

export interface ShapeCastRequest {
  queryId: number;
  shape: ShapeDescriptor;
  startPosition: Vec3;
  endPosition: Vec3;
  rotation: Quat;
  ignoreBodyId?: string;
}

export interface ShapeCastResponse {
  queryId: number;
  hit: boolean;
  hitBodyId?: string;
  fraction?: number;
  point?: Vec3;
  normal?: Vec3;
}

export interface ShapeProximityRequest {
  queryId: number;
  shape: ShapeDescriptor;
  position: Vec3;
  rotation: Quat;
  maxDistance: number;
  ignoreBodyId?: string;
}

export interface ShapeProximityResponse {
  queryId: number;
  hit: boolean;
  hitBodyId?: string;
  distance?: number;
  point?: Vec3;
  normal?: Vec3;
}

export interface PointProximityRequest {
  queryId: number;
  position: Vec3;
  maxDistance: number;
  ignoreBodyId?: string;
}

export interface PointProximityResponse {
  queryId: number;
  hit: boolean;
  hitBodyId?: string;
  distance?: number;
  point?: Vec3;
  normal?: Vec3;
}

export interface ConstraintDescriptor {
  id: string;
  bodyIdA: string;
  bodyIdB: string;
  type: ConstraintType;
  pivotA?: Vec3;
  pivotB?: Vec3;
  axisA?: Vec3;
  axisB?: Vec3;
  perpAxisA?: Vec3;
  perpAxisB?: Vec3;
  maxDistance?: number;
  // Spring-specific
  stiffness?: number;
  damping?: number;
  minDistance?: number;
  // 6DOF limits
  limits?: Array<{
    axis: number;
    minLimit?: number;
    maxLimit?: number;
    /** Soft limit (Babylon's SpringConstraint on the distance axis). */
    stiffness?: number;
    damping?: number;
  }>;
  /** Bodies joined by the constraint collide only when true (Babylon's default is off). */
  collision?: boolean;
}
