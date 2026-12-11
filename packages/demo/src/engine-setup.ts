import { Engine, Scene, ArcRotateCamera, HemisphericLight, Vector3, CubeTexture, HavokPlugin } from '@babylonjs/core';
import type { IPhysicsEnginePluginV2 } from '@babylonjs/core';
import { NetworkedRapierPlugin, RapierPlugin } from '@rapierphysicsplugin/client';
import { loadRapier, detectSIMDSupport, ComputeBackend } from '@rapierphysicsplugin/shared';
import { GRAVITY } from './context.js';
import type { DemoContext, EngineMode } from './context.js';

/** What the start screen chose: the engine and, for networked mode, where to connect. */
export interface EngineSelection {
  mode: EngineMode;
  serverUrl: string;
  roomId: string;
}

const DEFAULT_SERVER = 'ws://localhost:8080';
const DEFAULT_ROOM = 'demo';
const STORAGE_KEY = 'rapierDemo.server';

/** Why a server URL won't work from this page, or '' if it looks fine. */
export function serverUrlProblem(url: string, pageProtocol: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'Enter a full URL, such as wss://physics.example.com';
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return 'The URL must start with ws:// or wss://';
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  if (pageProtocol === 'https:' && parsed.protocol === 'ws:' && !local) {
    return 'This page is served over https, so browsers only allow wss:// servers (ws:// works for localhost only).';
  }
  return '';
}

/**
 * Waits for the engine picked on the start screen. The server and room come
 * from ?server= and ?room= if given, else from the last visit, else localhost.
 */
export function waitForEngineSelection(): Promise<EngineSelection> {
  const params = new URLSearchParams(window.location.search);
  let saved: { serverUrl?: string; roomId?: string } = {};
  try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'); } catch { /* private mode or bad JSON */ }

  const serverInput = document.getElementById('serverUrl') as HTMLInputElement;
  const roomInput = document.getElementById('roomId') as HTMLInputElement;
  const options = document.getElementById('serverOptions')!;
  const hint = document.getElementById('serverHint')!;
  const launch = document.getElementById('launchButton') as HTMLButtonElement;
  serverInput.value = params.get('server') ?? saved.serverUrl ?? DEFAULT_SERVER;
  roomInput.value = params.get('room') ?? saved.roomId ?? DEFAULT_ROOM;

  const selectedMode = () => (document.querySelector('input[name="engine"]:checked') as HTMLInputElement).value as EngineMode;
  if (params.get('server')) (document.querySelector('input[value="rapier-networked"]') as HTMLInputElement).checked = true;
  const refresh = () => {
    const networked = selectedMode() === 'rapier-networked';
    options.classList.toggle('shown', networked);
    const problem = networked ? serverUrlProblem(serverInput.value.trim(), window.location.protocol) : '';
    hint.textContent = problem;
    launch.disabled = problem !== '' || (networked && roomInput.value.trim() === '');
  };
  for (const radio of document.querySelectorAll('input[name="engine"]')) radio.addEventListener('change', refresh);
  serverInput.addEventListener('input', refresh);
  roomInput.addEventListener('input', refresh);
  refresh();

  return new Promise((resolve) => {
    launch.addEventListener('click', () => {
      const selection = { mode: selectedMode(), serverUrl: serverInput.value.trim(), roomId: roomInput.value.trim() };
      if (selection.mode === 'rapier-networked') {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ serverUrl: selection.serverUrl, roomId: selection.roomId })); } catch { /* ignore */ }
      }
      document.getElementById('engineSelector')!.style.display = 'none';
      resolve(selection);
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
export async function setUpEngine({ mode, serverUrl, roomId }: EngineSelection, debugEl: HTMLElement): Promise<DemoContext | null> {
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
      debugEl.textContent = `Connecting to ${serverUrl}...`;
      const result = await NetworkedRapierPlugin.createAsync(
        RAPIER, GRAVITY,
        { serverUrl, roomId, renderDelayMs: 300, clockSyncIntervalMs: 2000 },
        scene,
      );
      networked = result.plugin;
      rapier = networked;
      knownIds = new Set(result.snapshot.bodies.map((b) => b.id));
      enginePlugin = networked;
      debugEl.textContent = `Connected to ${serverUrl}, room ${roomId}.`;
    } catch (err) {
      const refused = err instanceof Error && err.message !== 'WebSocket connection failed';
      return fail(refused
        ? `Could not join room "${roomId}" on ${serverUrl}: ${err.message}. Reload to pick another.`
        : `Could not connect to ${serverUrl}. Is the server running? Reload to pick another.`);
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
