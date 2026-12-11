/**
 * One simulation step and the collision events it produces, in the form both
 * the client plugin (local mode) and the server's world use, so the two cannot
 * drift apart in the order things happen or in which pairs get which event.
 */
import type RAPIER from '@dimforge/rapier3d-compat';
import type { CollisionEventType } from './types.js';
import type { KinematicVelocities } from './kinematics.js';
import { stepKinematicVelocities } from './kinematics.js';
import { orderColliders } from './contact-info.js';
import { resetForces } from './fluids.js';
import { stepJoints } from './joints.js';

/** What a step needs. The client plugin and the server's world context both have these. */
export interface Steppable {
  world: RAPIER.World;
  eventQueue: RAPIER.EventQueue;
  kinematicVelocities: KinematicVelocities;
  /** Bodies with a force on them this step. */
  forcedBodies: Set<number>;
  /** Colliders created since the last step, which Rapier's queries can't see yet. */
  pendingColliders: Map<number, RAPIER.Collider>;
}

/**
 * Advances the world one step: kinematic bodies with a velocity move, fluid
 * forces are applied (`applyFluidForces`, which knows the caller's regions),
 * soft joints are updated, Rapier steps, and the step's forces are cleared.
 */
export function stepSimulation(s: Steppable, applyFluidForces: () => void): void {
  stepKinematicVelocities(s.world, s.kinematicVelocities);
  applyFluidForces();
  stepJoints(s.world);
  s.world.step(s.eventQueue);
  // Forces (applyForce, applyTorque, fluids) last one step, as in Babylon and Havok.
  resetForces(s.world, s.forcedBodies);
  // The step has brought the broad phase up to date: queries now see the new colliders.
  s.pendingColliders.clear();
}

/** Two touching colliders in the order Havok reports them, with what the caller knows each as. */
export interface ColliderPair<S> {
  colliderA: RAPIER.Collider;
  colliderB: RAPIER.Collider;
  a: S;
  b: S;
}

function pairKey(handle1: number, handle2: number): string {
  return handle1 < handle2 ? `${handle1}_${handle2}` : `${handle2}_${handle1}`;
}

/**
 * Turns the step's Rapier events into Havok's five: triggers entered and
 * exited, and collisions started, continued (every later step the pair still
 * touches) and finished. `activePairs` carries the touching pairs from step to
 * step. `sideOf` says what a collider belongs to (a body, an id); a pair with a
 * collider that is gone, or that belongs to nothing, is dropped without an event.
 */
export function drainCollisionPairs<S>(
  world: RAPIER.World,
  eventQueue: RAPIER.EventQueue,
  activePairs: Set<string>,
  sideOf: (collider: RAPIER.Collider) => S | null | undefined,
  emit: (type: CollisionEventType, pair: ColliderPair<S>) => void,
): void {
  const resolve = (handle1: number, handle2: number): ColliderPair<S> | null => {
    const c1 = world.getCollider(handle1);
    const c2 = world.getCollider(handle2);
    if (!c1 || !c2) return null;
    const [colliderA, colliderB] = orderColliders(c1, c2);
    const a = sideOf(colliderA);
    const b = sideOf(colliderB);
    if (a == null || b == null) return null;
    return { colliderA, colliderB, a, b };
  };

  // Pairs with a Rapier event this step; the rest of the active pairs get COLLISION_CONTINUED.
  const evented = new Set<string>();

  eventQueue.drainCollisionEvents((handle1: number, handle2: number, started: boolean) => {
    const key = pairKey(handle1, handle2);
    evented.add(key);
    const pair = resolve(handle1, handle2);
    if (!pair) {
      activePairs.delete(key);
      return;
    }
    if (pair.colliderA.isSensor() || pair.colliderB.isSensor()) {
      emit(started ? 'TRIGGER_ENTERED' : 'TRIGGER_EXITED', pair);
    } else if (started) {
      activePairs.add(key);
      emit('COLLISION_STARTED', pair);
    } else {
      activePairs.delete(key);
      emit('COLLISION_FINISHED', pair);
    }
  });

  for (const key of activePairs) {
    if (evented.has(key)) continue;
    const [h1, h2] = key.split('_');
    const pair = resolve(Number(h1), Number(h2));
    if (!pair) {
      activePairs.delete(key);
      continue;
    }
    emit('COLLISION_CONTINUED', pair);
  }
}
