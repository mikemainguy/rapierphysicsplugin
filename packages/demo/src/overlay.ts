import type { DemoContext } from './context.js';
import { formatBytes } from './util.js';

/** Fills the debug overlay each frame: engine stats, plus sync stats in networked mode. */
export function createOverlay(ctx: DemoContext, debugEl: HTMLElement): () => void {
  const { engine, scene, networked, stats } = ctx;

  if (!networked) {
    return () => {
      let bodyCount = 0;
      for (const mesh of scene.meshes) if (mesh.physicsBody) bodyCount++;
      debugEl.textContent =
        `FPS: ${engine.getFps().toFixed(0)}\n` +
        `Engine: ${ctx.isHavok ? 'Havok' : 'Rapier'} (local)\n` +
        `Bodies: ${bodyCount}\n` +
        `Collisions: ${stats.collisionsStarted} started, ${stats.collisionsContinued} continued\n` +
        `Query: ${stats.lastQuery}`;
    };
  }

  let lastTick = 0;
  let lastDeltaCount = 0;
  networked.onStateUpdate((state) => {
    lastTick = state.tick;
    lastDeltaCount = state.bodies.length;
  });
  const interpolator = networked.getReconciler().getInterpolator();
  const clockSync = networked.getClockSync();
  const IDLE_GAP_MS = 1000;

  return () => {
    const s = interpolator.getStats();
    let sampleInfo = '';
    if (s.sampleBodyId) {
      // Render time minus the freshest snapshot of any body. Healthy is about
      // -(renderDelay - broadcast interval). Positive means extrapolating; once
      // every body is at rest the server stops sending, so report idle.
      const gap = s.sampleRenderTime - s.sampleBufferNewest;
      sampleInfo =
        `  sample: ${s.sampleBodyId} buf[${s.sampleBufferLen}] t=${s.sampleT.toFixed(3)}\n` +
        (gap > IDLE_GAP_MS
          ? `  renderGap: idle (no updates for ${(gap / 1000).toFixed(1)} s)`
          : `  renderGap: ${gap.toFixed(0)} ms`);
    }
    debugEl.textContent =
      `FPS: ${engine.getFps().toFixed(0)}\n` +
      `Tick: ${lastTick}\n` +
      `RTT: ${clockSync.getRTT().toFixed(1)} ms\n` +
      `Clock offset: ${clockSync.getClockOffset().toFixed(1)} ms\n` +
      `Bodies: ${networked.totalBodyCount} (delta: ${lastDeltaCount})\n` +
      `Interp: ${s.interpolatedCount} extrap: ${s.extrapolatedCount} stale: ${s.staleCount} empty: ${s.emptyCount}\n` +
      `RenderDelay: ${s.renderDelay.toFixed(0)} ms\n` +
      `${sampleInfo}\n` +
      `WS sent: ${formatBytes(networked.bytesSent)}\n` +
      `WS recv: ${formatBytes(networked.bytesReceived)}\n` +
      `Collisions: ${stats.collisionsStarted} started, ${stats.collisionsContinued} continued\n` +
      `Query: ${stats.lastQuery}\n` +
      `Client: ${networked.getClientId() ?? 'local'}`;
  };
}
