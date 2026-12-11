/**
 * Demo entry: picks the engine, builds the scenes in scenes/index.ts and wires
 * the panel. A new demo goes in its own file under scenes/ and into SCENES.
 * The inspector (I key) is not imported: @babylonjs/inspector 8.5x needs React
 * and Fluent UI peer deps, so scene.debugLayer.show() loads it from the CDN.
 */
import { waitForEngineSelection, setUpEngine } from './engine-setup.js';
import { SceneManager } from './scene-manager.js';
import { SCENES } from './scenes/index.js';
import { setUpSpawning } from './tools/spawn.js';
import { setUpPointer, setUpCollisionCounter, setUpShapeCast, setUpSpinAll } from './tools/interaction.js';
import { createOverlay } from './overlay.js';
import type { EngineSelection } from './engine-setup.js';

async function start(selection: EngineSelection): Promise<void> {
  const debugEl = document.getElementById('debug')!;
  const ctx = await setUpEngine(selection, debugEl);
  if (!ctx) return;
  const { engine, scene, rapier, isNetworked } = ctx;

  window.addEventListener('keydown', (e) => {
    ctx.keysDown.add(e.code);
    if (e.key === 'i' || e.key === 'I') {
      if (scene.debugLayer.isVisible()) scene.debugLayer.hide();
      else scene.debugLayer.show({ embedMode: true });
    }
  });
  window.addEventListener('keyup', (e) => ctx.keysDown.delete(e.code));

  const scenes = new SceneManager(ctx, SCENES, document.getElementById('spawnPanel')!);

  // Start/Reset: networked asks the server to restart (every client rebuilds
  // when it does); local modes rebuild here.
  const simButton = document.getElementById('simButton') as HTMLButtonElement;
  const resetLocal = () => {
    scenes.resetLocal();
    ctx.stats.collisionsStarted = 0;
    ctx.stats.collisionsContinued = 0;
  };
  if (rapier) {
    simButton.textContent = rapier.simulationRunning ? 'Reset' : 'Start';
    simButton.addEventListener('click', () => (isNetworked ? rapier.startSimulation() : resetLocal()));
    rapier.onSimulationReset(() => {
      scenes.afterServerReset();
      simButton.textContent = 'Reset';
    });
  } else {
    simButton.textContent = 'Reset';
    simButton.addEventListener('click', resetLocal);
  }

  setUpSpawning(ctx);
  setUpPointer(ctx);
  setUpCollisionCounter(ctx);
  setUpShapeCast(ctx);
  setUpSpinAll(ctx);

  const updateOverlay = createOverlay(ctx, debugEl);
  engine.runRenderLoop(() => {
    scenes.update(engine.getDeltaTime() / 1000);
    scene.render();
    updateOverlay();
  });
}

waitForEngineSelection().then(start);
