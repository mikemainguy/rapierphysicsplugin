import type { ConstraintDescriptor, ConstraintUpdates } from '@rapierphysicsplugin/shared';
import { ManagedJoint } from '@rapierphysicsplugin/shared';
import type { PhysicsWorldContext } from './pw-types.js';

/** Adds a constraint, built the same way as on the client (shared ManagedJoint). */
export function addConstraint(ctx: PhysicsWorldContext, descriptor: ConstraintDescriptor): string {
  const { id, bodyIdA, bodyIdB } = descriptor;

  if (ctx.constraintMap.has(id)) {
    throw new Error(`Constraint with id "${id}" already exists`);
  }

  const rbA = ctx.bodyMap.get(bodyIdA);
  const rbB = ctx.bodyMap.get(bodyIdB);
  if (!rbA) throw new Error(`Body "${bodyIdA}" not found for constraint "${id}"`);
  if (!rbB) throw new Error(`Body "${bodyIdB}" not found for constraint "${id}"`);

  ctx.constraintMap.set(id, new ManagedJoint(ctx.rapier, ctx.world, descriptor, rbA, rbB));
  return id;
}

export function removeConstraint(ctx: PhysicsWorldContext, id: string): void {
  const joint = ctx.constraintMap.get(id);
  if (!joint) return;
  joint.remove();
  ctx.constraintMap.delete(id);
}

/** Enabled, contacts, and per-axis limits, motors and friction, as sent by a client. */
export function updateConstraint(ctx: PhysicsWorldContext, id: string, updates: ConstraintUpdates): void {
  ctx.constraintMap.get(id)?.applyUpdates(updates);
}

export function hasConstraint(ctx: PhysicsWorldContext, id: string): boolean {
  return ctx.constraintMap.has(id);
}
