/**
 * Stand-ins for the suites that test wiring without a physics engine: plugin
 * state, a Rapier module, rigid bodies, Babylon bodies and vectors.
 *
 * What the engine does is tested against real Rapier, in the *-real suites.
 *
 * A field added to the plugin state is added here once, in makeRapierState or
 * makeNetworkedState. This file imports only types from Babylon and from the
 * plugin, so a suite is free to vi.mock those modules.
 */
import { vi } from 'vitest';
import type { RapierPluginState } from '../rapier/types.js';
import type { NetworkedPluginState } from '../networked/types.js';

// --- Vectors ---

/** Stands in for RAPIER.Vector3 and, where a suite passes one in, for a Babylon Vector3. */
export class MockVector3 {
  constructor(public x = 0, public y = 0, public z = 0) {}
  clone() { return new MockVector3(this.x, this.y, this.z); }
}

export class MockQuaternion {
  constructor(public x = 0, public y = 0, public z = 0, public w = 1) {}
  clone() { return new MockQuaternion(this.x, this.y, this.z, this.w); }
}

/** A Babylon-like vector whose `set` is a spy. */
export function makeBjsVector3(x = 0, y = 0, z = 0): any {
  return { x, y, z, set: vi.fn(), clone: () => makeBjsVector3(x, y, z) };
}

export function makeBjsQuaternion(x = 0, y = 0, z = 0, w = 1): any {
  return { x, y, z, w, set: vi.fn(), clone: () => makeBjsQuaternion(x, y, z, w) };
}

// --- Babylon bodies and shapes ---

/** A Babylon PhysicsBody; `node` adds to or replaces fields of its transform node. */
export function makeMockBody(name: string, node: Record<string, unknown> = {}): any {
  return {
    transformNode: {
      name,
      position: makeBjsVector3(),
      rotationQuaternion: null,
      getScene: () => null,
      metadata: null,
      isDisposed: vi.fn(() => false),
      dispose: vi.fn(),
      ...node,
    },
    _pluginData: {},
    _pluginDataInstances: undefined,
    shape: null,
    dispose: vi.fn(),
  };
}

export function makeMockShape(): any {
  return {};
}

// --- Rapier ---

let nextHandle = 100;

/** A Rapier rigid body: every method is a spy, every body has its own handle. */
export function makeMockRigidBody(overrides: Record<string, unknown> = {}): any {
  return {
    handle: nextHandle++,
    translation: vi.fn(() => ({ x: 1, y: 2, z: 3 })),
    rotation: vi.fn(() => ({ x: 0, y: 0, z: 0, w: 1 })),
    linvel: vi.fn(() => ({ x: 4, y: 5, z: 6 })),
    angvel: vi.fn(() => ({ x: 7, y: 8, z: 9 })),
    mass: vi.fn(() => 10),
    localCom: vi.fn(() => ({ x: 0.1, y: 0.2, z: 0.3 })),
    principalInertia: vi.fn(() => ({ x: 1, y: 1, z: 1 })),
    principalInertiaLocalFrame: vi.fn(() => ({ x: 0, y: 0, z: 0, w: 1 })),
    enableCcd: vi.fn(),
    setTranslation: vi.fn(),
    setRotation: vi.fn(),
    setLinvel: vi.fn(),
    setAngvel: vi.fn(),
    setLinearDamping: vi.fn(),
    linearDamping: vi.fn(() => 0.5),
    setAngularDamping: vi.fn(),
    angularDamping: vi.fn(() => 0.8),
    setAdditionalMassProperties: vi.fn(),
    recomputeMassPropertiesFromColliders: vi.fn(),
    applyImpulse: vi.fn(),
    applyImpulseAtPoint: vi.fn(),
    applyTorqueImpulse: vi.fn(),
    addForceAtPoint: vi.fn(),
    addTorque: vi.fn(),
    setGravityScale: vi.fn(),
    gravityScale: vi.fn(() => 1.5),
    setBodyType: vi.fn(),
    bodyType: vi.fn(() => 0),
    isDynamic: vi.fn(() => true),
    isKinematic: vi.fn(() => false),
    isFixed: vi.fn(() => false),
    isValid: vi.fn(() => true),
    setNextKinematicTranslation: vi.fn(),
    setNextKinematicRotation: vi.fn(),
    ...overrides,
  };
}

/** A dynamic body at rest at the origin: mass 5, no linear damping, 0.1 angular damping. */
export function makeRestingRigidBody(handle = 1): any {
  return makeMockRigidBody({
    handle,
    mass: () => 5,
    linearDamping: () => 0,
    angularDamping: () => 0.1,
    translation: () => ({ x: 0, y: 0, z: 0 }),
    linvel: () => ({ x: 0, y: 0, z: 0 }),
    angvel: () => ({ x: 0, y: 0, z: 0 }),
  });
}

function makeBodyDesc(): any {
  const desc: any = { setTranslation: vi.fn(() => desc), setRotation: vi.fn(() => desc), setAngularDamping: vi.fn(() => desc) };
  return desc;
}

function makeBodyDescs() {
  return {
    dynamic: vi.fn(() => makeBodyDesc()),
    fixed: vi.fn(() => makeBodyDesc()),
    kinematicPositionBased: vi.fn(() => makeBodyDesc()),
  };
}

/**
 * The Rapier module, enough to construct a plugin. Every body the world
 * creates is `rigidBody`. `world` adds to or replaces members of each World,
 * for spies a suite wants to share across worlds.
 */
export function makeMockRapier(rigidBody: unknown = makeRestingRigidBody(), world: Record<string, unknown> = {}): any {
  const joint = () => ({});
  return {
    World: class {
      gravity = { x: 0, y: -9.81, z: 0 };
      timestep = 1 / 60;
      createRigidBody = () => rigidBody;
      createCollider = () => ({});
      createImpulseJoint = vi.fn(() => ({}));
      removeImpulseJoint = vi.fn();
      step = vi.fn();
      free = vi.fn();
      forEachRigidBody() {}
      removeRigidBody() {}
      removeCollider() {}
      constructor() { Object.assign(this, world); }
    },
    EventQueue: class {
      drainCollisionEvents() {}
      drainContactForceEvents() {}
      free = vi.fn();
    },
    Vector3: MockVector3,
    Quaternion: MockQuaternion,
    RigidBodyDesc: makeBodyDescs(),
    RigidBodyType: { Dynamic: 0, Fixed: 1, KinematicPositionBased: 2 },
    ActiveEvents: { COLLISION_EVENTS: 1 },
    JointData: { spherical: joint, revolute: joint, prismatic: joint, fixed: joint, generic: joint, rope: joint, spring: joint },
  };
}

// --- Plugin state ---

/** An empty RapierPluginState over a spy world. */
export function makeRapierState(overrides: Partial<RapierPluginState> = {}): RapierPluginState {
  return {
    rapier: {
      RigidBodyDesc: makeBodyDescs(),
      RigidBodyType: { Dynamic: 0, Fixed: 1, KinematicPositionBased: 2 },
      Vector3: MockVector3,
      Quaternion: MockQuaternion,
    } as any,
    world: {
      createRigidBody: vi.fn(() => makeMockRigidBody()),
      removeRigidBody: vi.fn(),
      createCollider: vi.fn(),
      removeCollider: vi.fn(),
    } as any,
    defaultDensity: 1000,
    massRatioWarning: false,
    massRatioWarned: false,
    materialWarnings: false,
    combineModeWarned: false,
    staticFrictionWarned: false,
    filterMaskWarning: false,
    filterMaskWarned: false,
    fluidMedium: null,
    fluidRegions: new Map(),
    fluidBodies: new Map(),
    forcedBodies: new Set(),
    kinematicVelocities: new Map(),
    colliderDensity: new Map(),
    userMassProps: new WeakMap(),
    massCache: new WeakMap(),
    bodyToRigidBody: new Map(),
    bodyToColliders: new Map(),
    shapeToColliderDesc: new Map(),
    shapeTypeMap: new Map(),
    shapeMaterialMap: new Map(),
    shapeDensityMap: new Map(),
    shapeFilterMembership: new Map(),
    shapeFilterCollide: new Map(),
    shapeRawData: new Map(),
    bodyCollisionObservables: new Map(),
    bodyCollisionEndedObservables: new Map(),
    constraintToJoint: new Map(),
    constraintBodies: new Map(),
    constraintAxisState: new Map(),
    constraintDescriptors: new Map(),
    collisionCallbackEnabled: new Set(),
    collisionEndedCallbackEnabled: new Set(),
    triggerShapes: new Set(),
    bodyIdToPhysicsBody: new Map(),
    bodyToId: new Map(),
    bodyToShape: new Map(),
    shapeToBody: new Map(),
    compoundChildren: new Map(),
    bodyEventMask: new Map(),
    colliderHandleToBody: new Map(),
    pendingColliders: new Map(),
    bodyToInstanceRigidBodies: new Map(),
    bodyToInstanceColliders: new Map(),
    activeCollisionPairs: new Set(),
    onCollisionObservable: { notifyObservers: vi.fn() } as any,
    onCollisionEndedObservable: { notifyObservers: vi.fn() } as any,
    onTriggerCollisionObservable: { notifyObservers: vi.fn() } as any,
    ...overrides,
  };
}

/** An empty NetworkedPluginState: makeRapierState plus a spy sync client. */
export function makeNetworkedState(overrides: Partial<NetworkedPluginState> = {}): NetworkedPluginState {
  return {
    ...makeRapierState(),
    eventQueue: { drainCollisionEvents: vi.fn(), drainContactForceEvents: vi.fn() } as any,
    syncClient: {
      addBody: vi.fn(),
      removeBody: vi.fn(),
      getClockSync: vi.fn(() => ({ getServerTime: vi.fn(() => Date.now()) })),
      getReconciler: vi.fn(() => ({
        getInterpolator: vi.fn(() => ({ resetStats: vi.fn() })),
        getInterpolatedRemoteState: vi.fn(() => null),
      })),
      getClientId: vi.fn(() => 'client-1'),
    } as any,
    scene: null,
    idToBody: new Map(),
    pendingBodies: new Map(),
    shapeParamsCache: new Map(),
    pendingDescriptors: new Map(),
    remoteBodyCreationIds: new Set(),
    remoteBodies: new Set(),
    geometryCache: new Map(),
    sentGeometryHashes: new Set(),
    materialCache: new Map(),
    textureCache: new Map(),
    sentMaterialHashes: new Set(),
    sentTextureHashes: new Set(),
    textureObjectUrls: new Map(),
    constraintToNetId: new Map(),
    localConstraintIds: new Set(),
    remoteConstraintJoints: new Map(),
    bodyMassOverride: new Map(),
    collisionCount: 0,
    config: { serverUrl: 'ws://localhost', roomId: 'test' } as any,
    simulationResetCallbacks: [],
    stateUpdateCallbacks: [],
    ...overrides,
  };
}
