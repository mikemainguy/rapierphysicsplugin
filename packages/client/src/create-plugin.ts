import type { Scene } from '@babylonjs/core';
import { Vector3 } from '@babylonjs/core';
import type { RoomSnapshot, ComputeBackend } from '@rapierphysicsplugin/shared';
import { loadRapier, detectSIMDSupport, ComputeBackend as CB } from '@rapierphysicsplugin/shared';
import { RapierPlugin } from './rapier/plugin.js';
import { NetworkedRapierPlugin } from './networked/plugin.js';
import type { FluidSettingsInput } from './rapier/fluid-ops.js';

export interface RapierPhysicsConfig {
  gravity?: Vector3;
  backend?: ComputeBackend;
  /**
   * Density of shapes with none set, in kg/m³. Defaults to 1000, as in
   * Babylon's Havok plugin; set 1 for the behaviour before 1.0.21. In networked
   * mode, use the same value as the server's `defaultDensity`.
   */
  defaultDensity?: number;
  /**
   * Local mode: warn once when dynamic bodies whose masses differ by at least
   * this ratio touch (default 1000; false: never). In networked mode the
   * server warns instead (PhysicsServerOptions.massRatioWarning).
   */
  massRatioWarning?: number | false;
  /**
   * Local mode: warn once about friction/restitution combine modes Rapier
   * can't follow and about staticFriction (default true). In networked mode
   * the server warns instead (PhysicsServerOptions.materialWarnings).
   */
  materialWarnings?: boolean;
  /**
   * Warn once when a collision filter mask uses groups 16–31, which Rapier
   * doesn't have (default true).
   */
  filterMaskWarning?: boolean;
  /**
   * The fluid around everything, e.g. { density: Density.AIR, velocity: wind }.
   * Default: none (a vacuum). In networked mode it is sent to the room's server.
   */
  fluidMedium?: FluidSettingsInput;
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
        defaultDensity: config.defaultDensity,
      },
      scene,
    );
    if (config.fluidMedium) result.plugin.setFluidMedium(config.fluidMedium);
    return { plugin: result.plugin, snapshot: result.snapshot };
  }

  const plugin = new RapierPlugin(RAPIER, gravity, { defaultDensity: config?.defaultDensity, massRatioWarning: config?.massRatioWarning, materialWarnings: config?.materialWarnings, filterMaskWarning: config?.filterMaskWarning, fluidMedium: config?.fluidMedium });
  scene.enablePhysics(gravity, plugin);
  return { plugin };
}
