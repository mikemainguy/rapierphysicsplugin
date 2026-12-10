/**
 * Collision and trigger events, reported the way Babylon's Havok plugin does:
 * - Collision events are reported only for pairs where at least one body has
 *   setCollisionCallbackEnabled(true) (or, for COLLISION_FINISHED alone,
 *   setCollisionEndedCallbackEnabled(true)). They then reach the global
 *   observable and the body observables of both bodies.
 * - Trigger events always reach onTriggerCollisionObservable, and nothing else.
 * - Each event is seen from `collider`: `point` is on it in world space, `normal`
 *   points toward `collidedAgainst`, `distance` is the signed separation.
 * - A body that can move is `collider` when the other is static (the global
 *   observable sees the pair from that side).
 */
import type RAPIER from '@dimforge/rapier3d-compat';
import { Vector3, PhysicsEventType } from '@babylonjs/core';
import type {
  PhysicsBody,
  PhysicsMaterial,
  IPhysicsCollisionEvent,
  IBasePhysicsCollisionEvent,
} from '@babylonjs/core';
import {
  contactInfo, orderColliders, excessiveMassRatio, massRatioWarningText,
  combineModeMismatch, combineModeWarningText, DEFAULT_FRICTION_COMBINE, DEFAULT_RESTITUTION_COMBINE,
} from '@rapierphysicsplugin/shared';
import type { CollisionEventData, ContactInfo } from '@rapierphysicsplugin/shared';
import type { RapierPluginState } from './types.js';
import { instanceIndexOf } from './body-ops.js';

interface Side {
  body: PhysicsBody;
  index: number;
}

function pairKey(a: number, b: number): string {
  return a < b ? `${a}_${b}` : `${b}_${a}`;
}

/** Whether a collision event of this type is reported for the pair at all. */
function isReported(state: RapierPluginState, type: PhysicsEventType, a: PhysicsBody, b: PhysicsBody): boolean {
  if (state.collisionCallbackEnabled.has(a) || state.collisionCallbackEnabled.has(b)) return true;
  return type === PhysicsEventType.COLLISION_FINISHED
    && (state.collisionEndedCallbackEnabled.has(a) || state.collisionEndedCallbackEnabled.has(b));
}

function dispatch(state: RapierPluginState, type: PhysicsEventType, a: Side, b: Side, contact: ContactInfo | null): void {
  const baseA: IBasePhysicsCollisionEvent = {
    collider: a.body, colliderIndex: a.index, collidedAgainst: b.body, collidedAgainstIndex: b.index, type,
  };

  if (type === PhysicsEventType.TRIGGER_ENTERED || type === PhysicsEventType.TRIGGER_EXITED) {
    state.onTriggerCollisionObservable.notifyObservers(baseA);
    return;
  }
  if (!isReported(state, type, a.body, b.body)) return;

  const baseB: IBasePhysicsCollisionEvent = {
    collider: b.body, colliderIndex: b.index, collidedAgainst: a.body, collidedAgainstIndex: a.index, type,
  };

  if (type === PhysicsEventType.COLLISION_FINISHED) {
    state.onCollisionEndedObservable.notifyObservers(baseA);
    state.bodyCollisionEndedObservables.get(a.body)?.notifyObservers(baseA);
    state.bodyCollisionEndedObservables.get(b.body)?.notifyObservers(baseB);
    return;
  }

  let eventA: IPhysicsCollisionEvent;
  let eventB: IPhysicsCollisionEvent;
  if (contact) {
    const { point: p, normal: n, distance: d, impulse } = contact;
    eventA = {
      ...baseA, impulse, distance: d,
      point: new Vector3(p.x, p.y, p.z),
      normal: new Vector3(n.x, n.y, n.z),
    };
    eventB = {
      ...baseB, impulse, distance: d,
      point: new Vector3(p.x + n.x * d, p.y + n.y * d, p.z + n.z * d),
      normal: new Vector3(-n.x, -n.y, -n.z),
    };
  } else {
    eventA = { ...baseA, point: null, normal: null, distance: 0, impulse: 0 };
    eventB = { ...baseB, point: null, normal: null, distance: 0, impulse: 0 };
  }

  state.onCollisionObservable.notifyObservers(eventA);
  state.bodyCollisionObservables.get(a.body)?.notifyObservers(eventA);
  state.bodyCollisionObservables.get(b.body)?.notifyObservers(eventB);
}

function side(state: RapierPluginState, collider: RAPIER.Collider): Side | null {
  const body = state.colliderHandleToBody.get(collider.handle);
  if (!body) return null;
  return { body, index: instanceIndexOf(state, body, collider) ?? 0 };
}

/** Resolves a pair of collider handles to ordered colliders and sides, or null if either is gone. */
function resolvePair(state: RapierPluginState, handle1: number, handle2: number) {
  const c1 = state.world.getCollider(handle1);
  const c2 = state.world.getCollider(handle2);
  if (!c1 || !c2) return null;
  const [colliderA, colliderB] = orderColliders(c1, c2);
  const a = side(state, colliderA);
  const b = side(state, colliderB);
  if (!a || !b) return null;
  return { colliderA, colliderB, a, b };
}

function emitContact(state: RapierPluginState, type: PhysicsEventType, pair: NonNullable<ReturnType<typeof resolvePair>>): void {
  // Measuring the contact is the costly part, so skip it for pairs nobody listens to.
  if (!isReported(state, type, pair.a.body, pair.b.body)) return;
  dispatch(state, type, pair.a, pair.b, contactInfo(state.world, pair.colliderA, pair.colliderB));
}

function checkMassRatio(state: RapierPluginState, pair: NonNullable<ReturnType<typeof resolvePair>>): void {
  const limit = state.massRatioWarning;
  if (limit === false || state.massRatioWarned) return;
  const r = excessiveMassRatio(pair.colliderA, pair.colliderB, limit);
  if (!r) return;
  state.massRatioWarned = true;
  const name = (s: Side) => s.body.transformNode?.name ?? 'body';
  console.warn(`[rapierphysicsplugin] ${massRatioWarningText(name(pair.a), name(pair.b), r, limit)}`);
}

function checkCombineModes(state: RapierPluginState, pair: NonNullable<ReturnType<typeof resolvePair>>): void {
  if (!state.materialWarnings || state.combineModeWarned) return;
  const ma = materialOf(state, pair.a.body);
  const mb = materialOf(state, pair.b.body);
  const friction = combineModeMismatch(ma?.frictionCombine ?? DEFAULT_FRICTION_COMBINE, mb?.frictionCombine ?? DEFAULT_FRICTION_COMBINE);
  const restitution = combineModeMismatch(ma?.restitutionCombine ?? DEFAULT_RESTITUTION_COMBINE, mb?.restitutionCombine ?? DEFAULT_RESTITUTION_COMBINE);
  const mismatch = restitution ? ['restitution', restitution] as const : friction ? ['friction', friction] as const : null;
  if (!mismatch) return;
  state.combineModeWarned = true;
  const name = (s: Side) => s.body.transformNode?.name ?? 'body';
  console.warn(`[rapierphysicsplugin] ${combineModeWarningText(name(pair.a), name(pair.b), mismatch[0], mismatch[1])}`);
}

function materialOf(state: RapierPluginState, body: PhysicsBody): PhysicsMaterial | undefined {
  const shape = state.bodyToShape.get(body);
  return shape ? state.shapeMaterialMap.get(shape) : undefined;
}

export function processCollisionEvents(
  state: RapierPluginState,
  eventQueue: RAPIER.EventQueue,
): void {
  // Pairs with a Rapier event this step; the rest of the active pairs get COLLISION_CONTINUED.
  const eventedPairs = new Set<string>();

  eventQueue.drainCollisionEvents((handle1: number, handle2: number, started: boolean) => {
    const key = pairKey(handle1, handle2);
    eventedPairs.add(key);

    const pair = resolvePair(state, handle1, handle2);
    if (!pair) {
      state.activeCollisionPairs.delete(key);
      return;
    }

    if (pair.colliderA.isSensor() || pair.colliderB.isSensor()) {
      const type = started ? PhysicsEventType.TRIGGER_ENTERED : PhysicsEventType.TRIGGER_EXITED;
      dispatch(state, type, pair.a, pair.b, null);
    } else if (started) {
      state.activeCollisionPairs.add(key);
      checkMassRatio(state, pair);
      checkCombineModes(state, pair);
      emitContact(state, PhysicsEventType.COLLISION_STARTED, pair);
    } else {
      state.activeCollisionPairs.delete(key);
      dispatch(state, PhysicsEventType.COLLISION_FINISHED, pair.a, pair.b, null);
    }
  });

  for (const key of state.activeCollisionPairs) {
    if (eventedPairs.has(key)) continue;
    const [h1, h2] = key.split('_');
    const pair = resolvePair(state, Number(h1), Number(h2));
    if (!pair) {
      state.activeCollisionPairs.delete(key);
      continue;
    }
    emitContact(state, PhysicsEventType.COLLISION_CONTINUED, pair);
  }
}

/** Dispatches events computed by the server (networked mode), with the same rules as local events. */
export function injectCollisionEvents(state: RapierPluginState, events: CollisionEventData[]): void {
  for (const event of events) {
    const bodyA = state.bodyIdToPhysicsBody.get(event.bodyIdA);
    const bodyB = state.bodyIdToPhysicsBody.get(event.bodyIdB);
    if (!bodyA || !bodyB) continue;

    const type = PhysicsEventType[event.type as keyof typeof PhysicsEventType];
    const contact: ContactInfo | null = event.point && event.normal
      ? { point: event.point, normal: event.normal, distance: event.distance ?? 0, impulse: event.impulse }
      : null;
    dispatch(state, type, { body: bodyA, index: 0 }, { body: bodyB, index: 0 }, contact);
  }
}
