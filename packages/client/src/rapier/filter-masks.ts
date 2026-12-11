/**
 * Collision filter masks. Babylon's are 32-bit, and Havok uses all 32 groups.
 * Rapier has 16: a collider's groups are packed as memberships in the high 16
 * bits and the groups it collides with in the low 16. So only bits 0–15 of a
 * Babylon mask are used, and a mask that relies on a higher bit warns once.
 */
import type { RapierPluginState } from './types.js';

const LOW = 0xFFFF;

/** Rapier's packed interaction groups for a pair of Babylon masks (default: every group). */
export function packGroups(membership: number = LOW, collide: number = LOW): number {
  return ((membership & LOW) << 16) | (collide & LOW);
}

/** Rapier's test for two packed interaction groups. */
export function groupsInteract(a: number, b: number): boolean {
  return ((a >>> 16) & b & LOW) !== 0 && ((b >>> 16) & a & LOW) !== 0;
}

/**
 * Whether dropping bits 16–31 changes what a mask means. It does when the mask
 * picks out some of those groups, or only those groups. A mask with all of
 * them set, such as 0xFFFFFFFF or "everything but group 3", loses nothing.
 */
export function losesHighBits(mask: number): boolean {
  const high = mask >>> 16;
  return high !== 0 && (high !== LOW || (mask & LOW) === 0);
}

const hex = (mask: number) => '0x' + (mask >>> 0).toString(16).toUpperCase().padStart(8, '0');

/** Warns, once per plugin, about a mask that uses a group Rapier doesn't have. `what` names the mask. */
export function warnIfHighBits(state: RapierPluginState, mask: number | undefined, what: string): void {
  if (mask === undefined || !state.filterMaskWarning || state.filterMaskWarned || !losesHighBits(mask)) return;
  state.filterMaskWarned = true;
  console.warn(`[rapierphysicsplugin] ${what} ${hex(mask)} uses collision groups 16–31. Rapier has 16 groups where Babylon and Havok `
    + 'have 32, so only bits 0–15 of a mask are used and the rest are ignored: a shape whose only groups are above 15 collides with '
    + 'nothing and falls through the floor, and a query for those groups finds nothing. Use bits 0–15 (0x0001 to 0x8000). '
    + 'Shown once; set filterMaskWarning to false to turn it off.');
}
