/**
 * Collision filter masks. Babylon's are 32-bit; Rapier has 16 groups, packed
 * as memberships in the high 16 bits of a collider's groups and the groups it
 * collides with in the low 16. So only bits 0–15 of a Babylon mask are used.
 */
import type RAPIER from '@dimforge/rapier3d-compat';
import type { BodyUpdates } from './types.js';

const LOW = 0xFFFF;

/** Rapier's packed interaction groups for a pair of Babylon masks (default: every group). */
export function packGroups(membership: number = LOW, collide: number = LOW): number {
  return ((membership & LOW) << 16) | (collide & LOW);
}

/** Rapier's test for two packed interaction groups. */
export function groupsInteract(a: number, b: number): boolean {
  return ((a >>> 16) & b & LOW) !== 0 && ((b >>> 16) & a & LOW) !== 0;
}

/** Checks a body update from the network; throws a RangeError naming what is wrong. */
export function validBodyUpdates(updates: unknown): BodyUpdates {
  if (typeof updates !== 'object' || updates === null) throw new RangeError('Body updates must be an object');
  const { isTrigger, filterMembershipMask, filterCollideMask } = updates as Record<string, unknown>;
  if (isTrigger !== undefined && typeof isTrigger !== 'boolean') throw new RangeError('isTrigger must be true or false');
  for (const [name, mask] of [['filterMembershipMask', filterMembershipMask], ['filterCollideMask', filterCollideMask]] as const) {
    if (mask !== undefined && (typeof mask !== 'number' || !Number.isInteger(mask))) throw new RangeError(`${name} must be an integer`);
  }
  const valid: BodyUpdates = {};
  if (isTrigger !== undefined) valid.isTrigger = isTrigger as boolean;
  if (filterMembershipMask !== undefined) valid.filterMembershipMask = filterMembershipMask as number;
  if (filterCollideMask !== undefined) valid.filterCollideMask = filterCollideMask as number;
  return valid;
}

/**
 * Applies a trigger or filter-mask change to a body's colliders. A mask that
 * is not in `updates` keeps its value. Rapier wakes a body asleep on a collider
 * that stops being solid or stops colliding with it, so nothing more is needed.
 */
export function applyBodyUpdates(colliders: Iterable<RAPIER.Collider>, updates: BodyUpdates): void {
  for (const collider of colliders) {
    if (updates.isTrigger !== undefined) collider.setSensor(updates.isTrigger);
    if (updates.filterMembershipMask !== undefined || updates.filterCollideMask !== undefined) {
      const groups = collider.collisionGroups();
      collider.setCollisionGroups(packGroups(updates.filterMembershipMask ?? groups >>> 16, updates.filterCollideMask ?? groups & LOW));
    }
  }
}
