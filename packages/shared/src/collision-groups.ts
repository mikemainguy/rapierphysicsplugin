/**
 * Collision filter masks. Babylon's are 32-bit; Rapier has 16 groups, packed
 * as memberships in the high 16 bits of a collider's groups and the groups it
 * collides with in the low 16. So only bits 0–15 of a Babylon mask are used.
 */
import type RAPIER from '@dimforge/rapier3d-compat';
import type { BodyDescriptor, BodyUpdates } from './types.js';
import { applyColliderMaterial } from './materials.js';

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
  const { isTrigger, filterMembershipMask, filterCollideMask, material } = updates as Record<string, unknown>;
  if (isTrigger !== undefined && typeof isTrigger !== 'boolean') throw new RangeError('isTrigger must be true or false');
  for (const [name, mask] of [['filterMembershipMask', filterMembershipMask], ['filterCollideMask', filterCollideMask]] as const) {
    if (mask !== undefined && (typeof mask !== 'number' || !Number.isInteger(mask))) throw new RangeError(`${name} must be an integer`);
  }
  if (material !== undefined) {
    if (typeof material !== 'object' || material === null) throw new RangeError('material must be an object');
    const m = material as Record<string, unknown>;
    for (const name of ['friction', 'restitution'] as const) {
      if (m[name] !== undefined && (typeof m[name] !== 'number' || !Number.isFinite(m[name]) || (m[name] as number) < 0)) throw new RangeError(`material.${name} must be a number, 0 or more`);
    }
    for (const name of ['frictionCombine', 'restitutionCombine'] as const) {
      if (m[name] !== undefined && !(Number.isInteger(m[name]) && (m[name] as number) >= 0 && (m[name] as number) <= 4)) throw new RangeError(`material.${name} must be a combine mode, 0 to 4`);
    }
  }
  const valid: BodyUpdates = {};
  if (isTrigger !== undefined) valid.isTrigger = isTrigger as boolean;
  if (filterMembershipMask !== undefined) valid.filterMembershipMask = filterMembershipMask as number;
  if (filterCollideMask !== undefined) valid.filterCollideMask = filterCollideMask as number;
  if (material !== undefined) {
    const m = material as NonNullable<BodyUpdates['material']>;
    valid.material = {};
    for (const name of ['friction', 'restitution', 'frictionCombine', 'restitutionCombine'] as const) if (m[name] !== undefined) valid.material[name] = m[name];
  }
  return valid;
}

/**
 * Applies a trigger, filter-mask or material change to a body's colliders. A mask that
 * is not in `updates` keeps its value. Rapier wakes a body asleep on a collider
 * that stops being solid or stops colliding with it, so nothing more is needed.
 */
export function applyBodyUpdates(rapier: typeof RAPIER, colliders: Iterable<RAPIER.Collider>, updates: BodyUpdates): void {
  for (const collider of colliders) {
    if (updates.material) applyColliderMaterial(rapier, collider, updates.material);
    if (updates.isTrigger !== undefined) collider.setSensor(updates.isTrigger);
    if (updates.filterMembershipMask !== undefined || updates.filterCollideMask !== undefined) {
      const groups = collider.collisionGroups();
      collider.setCollisionGroups(packGroups(updates.filterMembershipMask ?? groups >>> 16, updates.filterCollideMask ?? groups & LOW));
    }
  }
}

/** A body's descriptor with updates applied, as a new object: what a client that joins later is sent. */
export function descriptorWithUpdates(descriptor: BodyDescriptor, updates: BodyUpdates): BodyDescriptor {
  const { material, ...rest } = updates;
  const next: BodyDescriptor = { ...descriptor, ...rest };
  if (material) {
    if (material.friction !== undefined) next.friction = material.friction;
    if (material.restitution !== undefined) next.restitution = material.restitution;
    // Unset combine modes mean the defaults again, so the old ones must go.
    for (const name of ['frictionCombine', 'restitutionCombine'] as const) {
      if (material[name] !== undefined) next[name] = material[name];
      else delete next[name];
    }
  }
  return next;
}
