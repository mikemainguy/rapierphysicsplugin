import { Engine, Scene, ArcRotateCamera, HemisphericLight, Vector3, CubeTexture, HavokPlugin } from '@babylonjs/core';
import type { IPhysicsEnginePluginV2 } from '@babylonjs/core';
import { NetworkedRapierPlugin, RapierPlugin } from '@rapierphysicsplugin/client';
import { loadRapier, detectSIMDSupport, ComputeBackend } from '@rapierphysicsplugin/shared';
import { GRAVITY } from './context.js';
import type { DemoContext, EngineMode } from './context.js';

/** Waits for the engine picked on the start screen. */
export function waitForEngineSelection(): Promise<EngineMode> {
  return new Promise((resolve) => {
    document.getElementById('launchButton')!.addEventListener('click', () => {
      const selected = (document.querySelector('input[name="engine"]:checked') as HTMLInputElement).value as EngineMode;
      document.getElementById('engineSelector')!.style.display = 'none';
      resolve(selected);
    });
  });
}

/** Rapier build from ?backend=, else SIMD when the browser supports it. */
function loadRapierForPage() {
  const backendParam = new URLSearchParams(window.location.search).get('backend') as ComputeBackend | null;
  const backend = backendParam ?? (detectSIMDSupport() ? ComputeBackend.WASM_SIMD : ComputeBackend.WASM_COMPAT);
  return loadRapier({ backend });
}

/**
 * Creates the engine, camera, light and physics for the chosen mode.
 * Returns null (with the scene still rendering) if the physics engine could not start.
 */
export async function setUpEngine(mode: EngineMode, debugEl: HTMLElement): Promise<DemoContext | null> {
  const canvas = document.getElementById('renderCanvas') as HTMLCanvasElement;
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  const engine = new Engine(canvas, true);
  const scene = new Scene(engine);
  window.addEventListener('resize', () => engine.resize());

  const camera = new ArcRotateCamera('camera', -Math.PI / 4, Math.PI / 3, 20, Vector3.Zero(), scene);
  camera.attachControl(canvas, true);
  camera.lowerRadiusLimit = 5;
  camera.upperRadiusLimit = 40;

  const light = new HemisphericLight('light', new Vector3(0, 1, 0), scene);
  light.intensity = 0.9;

  // Environment texture for PBR reflections.
  scene.environmentTexture = CubeTexture.CreateFromPrefilteredData('https://assets.babylonjs.com/environments/environmentSpecular.env', scene);

  let enginePlugin: IPhysicsEnginePluginV2;
  let rapier: RapierPlugin | null = null;
  let networked: NetworkedRapierPlugin | null = null;
  let knownIds = new Set<string>();

  const fail = (message: string) => {
    debugEl.textContent = message;
    engine.runRenderLoop(() => scene.render());
    return null;
  };

  if (mode === 'rapier-local') {
    debugEl.textContent = 'Loading Rapier...';
    rapier = new RapierPlugin(await loadRapierForPage(), GRAVITY);
    enginePlugin = rapier;
    scene.enablePhysics(GRAVITY, enginePlugin);
    debugEl.textContent = 'Ready (Rapier local).';
  } else if (mode === 'rapier-networked') {
    const RAPIER = await loadRapierForPage();
    try {
      debugEl.textContent = 'Connecting...';
      const result = await NetworkedRapierPlugin.createAsync(
        RAPIER, GRAVITY,
        { serverUrl: 'ws://localhost:8080', roomId: 'demo', renderDelayMs: 300, clockSyncIntervalMs: 2000 },
        scene,
      );
      networked = result.plugin;
      rapier = networked;
      knownIds = new Set(result.snapshot.bodies.map((b) => b.id));
      enginePlugin = networked;
      debugEl.textContent = 'Connected.';
    } catch {
      return fail('Failed to connect to server');
    }
  } else {
    try {
      debugEl.textContent = 'Loading Havok...';
      const { default: HavokPhysics } = await import('@babylonjs/havok');
      const havok = await HavokPhysics({ locateFile: () => '/HavokPhysics.wasm' });
      enginePlugin = new HavokPlugin(true, havok);
      scene.enablePhysics(GRAVITY, enginePlugin);
      debugEl.textContent = 'Ready (Havok local).';
    } catch (e) {
      return fail(`Failed to load Havok: ${e}`);
    }
  }

  return {
    mode,
    isNetworked: mode === 'rapier-networked',
    isHavok: mode === 'havok',
    engine,
    scene,
    camera,
    enginePlugin,
    rapier,
    networked,
    knownIds,
    keysDown: new Set(),
    protectedNames: new Set(),
    stats: { collisionsStarted: 0, collisionsContinued: 0, lastQuery: 'none' },
  };
}
