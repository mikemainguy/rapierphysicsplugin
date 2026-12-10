import type { DemoContext, EngineMode } from '../context.js';

/** A button a scene shows while it is on. */
export interface SceneControl {
  label(): string;
  /** Button colour. */
  color: string;
  title?: string;
  onClick(): void;
}

/** What a created scene hands back. */
export interface SceneHandle {
  /** Removes everything the scene created. */
  dispose(): void;
  /** Called every frame before rendering. */
  update?(dt: number): void;
  controls?: SceneControl[];
}

/**
 * One demo scene. main.ts lists them; the scene manager creates them, gives
 * toggles to the optional ones, and handles Reset.
 */
export interface DemoScene {
  id: string;
  /** Engine modes it appears in. */
  modes: readonly EngineMode[];
  /** Present: the scene starts off and gets an on/off button. Absent: always on. */
  toggle?: { label: string; color: string; title?: string };
  /** Networked: skip creating it if the server already has this body (another client made it). */
  serverBodyId?: string;
  /** Local Reset: build it again (default) or turn it off. */
  onLocalReset?: 'rebuild' | 'off';
  /** Server reset (networked Start): build again (default), turn off, or leave it alone. */
  onServerReset?: 'rebuild' | 'off' | 'keep';
  create(ctx: DemoContext): SceneHandle;
}

export const ALL_MODES: readonly EngineMode[] = ['rapier-local', 'rapier-networked', 'havok'];
export const RAPIER_MODES: readonly EngineMode[] = ['rapier-local', 'rapier-networked'];
