import type { Scene } from '@babylonjs/core';
import { Vector3 } from '@babylonjs/core';
import type { RoomSnapshot, ComputeBackend } from '@rapierphysicsplugin/shared';
import { loadRapier, detectSIMDSupport, ComputeBackend as CB } from '@rapierphysicsplugin/shared';
import { RapierPlugin } from './rapier/plugin.js';
import { NetworkedRapierPlugin } from './networked/plugin.js';

export interface RapierPhysicsConfig {
  gravity?: Vector3;
  backend?: ComputeBackend;
  networked?: {
    serverUrl: string;
    roomId: string;
    renderDelayMs?: number;
    clockSyncIntervalMs?: number;
  };
}

export async function createPhysicsPlugin(
  scene: Scene,
  config?: RapierPhysicsConfig,
): Promise<{ plugin: RapierPlugin; snapshot?: RoomSnapshot }> {
  const gravity = config?.gravity ?? new Vector3(0, -9.81, 0);
  const backend = config?.backend ?? (detectSIMDSupport() ? CB.WASM_SIMD : CB.WASM_COMPAT);
  const RAPIER = await loadRapier({ backend });

  if (config?.networked) {
    const result = await NetworkedRapierPlugin.createAsync(
      RAPIER,
      gravity,
      {
        serverUrl: config.networked.serverUrl,
        roomId: config.networked.roomId,
        renderDelayMs: config.networked.renderDelayMs,
        clockSyncIntervalMs: config.networked.clockSyncIntervalMs,
      },
      scene,
    );
    return { plugin: result.plugin, snapshot: result.snapshot };
  }

  const plugin = new RapierPlugin(RAPIER, gravity);
  scene.enablePhysics(gravity, plugin);
  return { plugin };
}
