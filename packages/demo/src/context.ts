import { Vector3 } from '@babylonjs/core';
import type { Engine, Scene, ArcRotateCamera, IPhysicsEnginePluginV2 } from '@babylonjs/core';
import type { NetworkedRapierPlugin, RapierPlugin } from '@rapierphysicsplugin/client';

export type EngineMode = 'rapier-local' | 'rapier-networked' | 'havok';

export const GRAVITY = new Vector3(0, -9.81, 0);

/** Everything a scene or tool needs from the running demo. */
export interface DemoContext {
  mode: EngineMode;
  isNetworked: boolean;
  isHavok: boolean;
  engine: Engine;
  scene: Scene;
  camera: ArcRotateCamera;
  enginePlugin: IPhysicsEnginePluginV2;
  /** The Rapier plugin (local or networked); null in Havok mode. */
  rapier: RapierPlugin | null;
  networked: NetworkedRapierPlugin | null;
  /** Body ids the server already had when this client joined (networked only). */
  knownIds: Set<string>;
  keysDown: Set<string>;
  /** Names of bodies that right-click removal and Spin All leave alone. */
  protectedNames: Set<string>;
  /** Numbers the overlay shows. */
  stats: { collisionsStarted: number; collisionsContinued: number; lastQuery: string };
}
