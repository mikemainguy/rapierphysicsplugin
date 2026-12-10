import type RAPIER from '@dimforge/rapier3d-compat';
import type { PhysicsBody } from '@babylonjs/core';
import { applyFluids } from '@rapierphysicsplugin/shared';
import type { FluidSettings, BodyFluidSettings, FluidRegion, Vec3 } from '@rapierphysicsplugin/shared';
import type { RapierPluginState } from './types.js';

/** Settings as given by the user: Babylon Vector3 or plain { x, y, z }. */
export interface FluidSettingsInput {
  density: number;
  velocity?: Vec3;
  damping?: number;
}

export function toFluidSettings(input: FluidSettingsInput): FluidSettings {
  if (!(input.density >= 0)) throw new RangeError(`Fluid density must be a number >= 0 (kg/m³), got ${input.density}`);
  const v = input.velocity;
  return {
    density: input.density,
    velocity: v ? { x: v.x, y: v.y, z: v.z } : undefined,
    damping: input.damping,
  };
}

/** The body's rigid bodies: its own, or one per thin instance. */
function rigidBodiesOf(state: RapierPluginState, body: PhysicsBody): RAPIER.RigidBody[] {
  const instances = state.bodyToInstanceRigidBodies.get(body);
  if (instances && instances.length > 0) return instances;
  const rb = state.bodyToRigidBody.get(body);
  return rb ? [rb] : [];
}

export function setFluidRegion(state: RapierPluginState, body: PhysicsBody, settings: FluidSettings | null): void {
  if (settings === null) {
    state.fluidRegions.delete(body);
    return;
  }
  state.fluidRegions.set(body, settings);
  const solid = rigidBodiesOf(state, body).some((rb) => {
    for (let i = 0; i < rb.numColliders(); i++) if (!rb.collider(i).isSensor()) return true;
    return false;
  });
  if (solid) {
    console.warn(`[rapierphysicsplugin] Fluid region "${body.transformNode?.name ?? 'body'}" is not a trigger: `
      + 'bodies will collide with it instead of entering it. Make its shape a trigger (isTrigger: true).');
  }
}

/** Runs the fluid forces for one step; nothing happens without a medium or regions. */
export function stepFluids(state: RapierPluginState): void {
  if (!state.fluidMedium && state.fluidRegions.size === 0) return;
  const regions: FluidRegion[] = [];
  for (const [body, settings] of state.fluidRegions) {
    for (const rb of rigidBodiesOf(state, body)) regions.push({ body: rb, settings });
  }
  const bodies = new Map<number, BodyFluidSettings>();
  for (const [body, settings] of state.fluidBodies) {
    for (const rb of rigidBodiesOf(state, body)) bodies.set(rb.handle, settings);
  }
  applyFluids(state.rapier, state.world, { medium: state.fluidMedium, regions, bodies }, state.world.timestep, state.forcedBodies);
}

export function forgetBody(state: RapierPluginState, body: PhysicsBody): void {
  state.fluidRegions.delete(body);
  state.fluidBodies.delete(body);
}
