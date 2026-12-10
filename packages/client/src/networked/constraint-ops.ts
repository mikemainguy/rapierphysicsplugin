import type {
  PhysicsBody,
  PhysicsConstraint,
} from '@babylonjs/core';
import type {
  ConstraintDescriptor,
  ConstraintUpdates,
} from '@rapierphysicsplugin/shared';
import { ManagedJoint } from '@rapierphysicsplugin/shared';
import { buildConstraintDescriptor } from '../rapier/constraint-ops.js';
import type { NetworkedPluginState } from './types.js';

/** Buffer updates for constraints whose creation hasn't been sent yet. */
const pendingUpdates = new Map<string, ConstraintUpdates[]>();

export function onAddConstraint(
  state: NetworkedPluginState,
  body: PhysicsBody,
  childBody: PhysicsBody,
  constraint: PhysicsConstraint,
): void {
  const bodyIdA = state.bodyToId.get(body);
  const bodyIdB = state.bodyToId.get(childBody);
  if (bodyIdA && bodyIdB) {
    const descriptor = buildConstraintDescriptor(constraint);
    descriptor.id = `${bodyIdA}_${bodyIdB}_${crypto.randomUUID().slice(0, 8)}`;
    descriptor.bodyIdA = bodyIdA;
    descriptor.bodyIdB = bodyIdB;

    state.constraintToNetId.set(constraint, descriptor.id);
    state.localConstraintIds.add(descriptor.id);
    pendingUpdates.set(descriptor.id, []);

    queueMicrotask(() => {
      queueMicrotask(() => {
        state.syncClient.addConstraint(descriptor);
        const queued = pendingUpdates.get(descriptor.id);
        pendingUpdates.delete(descriptor.id);
        if (queued) {
          for (const update of queued) {
            state.syncClient.updateConstraint(descriptor.id, update);
          }
        }
      });
    });
  }
}

export function onDisposeConstraint(
  state: NetworkedPluginState,
  constraint: PhysicsConstraint,
): void {
  const netId = state.constraintToNetId.get(constraint);
  if (netId) {
    state.syncClient.removeConstraint(netId);
    state.constraintToNetId.delete(constraint);
    state.localConstraintIds.delete(netId);
  }
}

export function sendConstraintUpdate(
  state: NetworkedPluginState,
  constraint: PhysicsConstraint,
  updates: ConstraintUpdates,
): void {
  const netId = state.constraintToNetId.get(constraint);
  if (netId) {
    const queue = pendingUpdates.get(netId);
    if (queue) {
      queue.push(updates);
    } else {
      state.syncClient.updateConstraint(netId, updates);
    }
  }
}

export function handleConstraintAdded(state: NetworkedPluginState, descriptor: ConstraintDescriptor): void {
  if (state.localConstraintIds.has(descriptor.id)) return;

  const bodyA = state.idToBody.get(descriptor.bodyIdA);
  const bodyB = state.idToBody.get(descriptor.bodyIdB);
  if (!bodyA || !bodyB) return;

  const rbA = state.bodyToRigidBody.get(bodyA);
  const rbB = state.bodyToRigidBody.get(bodyB);
  if (!rbA || !rbB) return;

  state.remoteConstraintJoints.set(descriptor.id, new ManagedJoint(state.rapier, state.world, descriptor, rbA, rbB));
}

/**
 * Handle incoming constraint removal.
 * Returns the PhysicsConstraint that needs super.disposeConstraint(),
 * or null if already handled (remote joint or not found).
 */
export function handleConstraintRemoved(
  state: NetworkedPluginState,
  constraintId: string,
): PhysicsConstraint | null {
  const remoteJoint = state.remoteConstraintJoints.get(constraintId);
  if (remoteJoint) {
    remoteJoint.remove();
    state.remoteConstraintJoints.delete(constraintId);
    return null;
  }

  for (const [constraint, netId] of state.constraintToNetId) {
    if (netId === constraintId) {
      state.constraintToNetId.delete(constraint);
      state.localConstraintIds.delete(constraintId);
      return constraint;
    }
  }
  return null;
}

export function handleConstraintUpdated(
  state: NetworkedPluginState,
  constraintId: string,
  updates: ConstraintUpdates,
): void {
  const remoteJoint = state.remoteConstraintJoints.get(constraintId);
  if (remoteJoint) {
    remoteJoint.applyUpdates(updates);
    return;
  }

  for (const [constraint, netId] of state.constraintToNetId) {
    if (netId === constraintId) {
      state.constraintToJoint.get(constraint)?.applyUpdates(updates);
      return;
    }
  }
}
