import type { DemoContext } from './context.js';
import type { DemoScene, SceneHandle } from './scenes/types.js';

interface Entry {
  scene: DemoScene;
  handle: SceneHandle | null;
  /** The scene's place in the panel: its toggle, or a hidden marker for always-on scenes. */
  anchor: HTMLElement;
  toggleButton: HTMLButtonElement | null;
  controlButtons: HTMLButtonElement[];
}

function button(label: string, color: string, title?: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.className = 'sceneButton';
  b.style.background = color;
  b.textContent = label;
  if (title) b.title = title;
  return b;
}

/**
 * Creates the scenes for the current mode, gives optional ones an on/off
 * button, shows each scene's controls while it is on, and handles Reset.
 */
export class SceneManager {
  private readonly entries: Entry[];

  constructor(private readonly ctx: DemoContext, scenes: readonly DemoScene[], panel: HTMLElement) {
    this.entries = scenes
      .filter((s) => s.modes.includes(ctx.mode))
      .map((scene) => {
        const toggle = scene.toggle;
        const toggleButton = toggle ? button('', toggle.color, toggle.title) : null;
        const anchor = toggleButton ?? document.createElement('span');
        if (!toggleButton) anchor.style.display = 'none';
        panel.appendChild(anchor);
        return { scene, handle: null, anchor, toggleButton, controlButtons: [] };
      });

    for (const entry of this.entries) {
      if (entry.toggleButton) {
        entry.toggleButton.addEventListener('click', () => this.setOn(entry, !entry.handle));
        this.refresh(entry);
      } else if (!(ctx.isNetworked && entry.scene.serverBodyId && ctx.knownIds.has(entry.scene.serverBodyId))) {
        // Another client already made it on the server.
        this.setOn(entry, true);
      }
    }
  }

  /** Calls every running scene's per-frame update. */
  update(dt: number): void {
    for (const entry of this.entries) entry.handle?.update?.(dt);
  }

  /** Local Reset: removes every body, then builds the scenes again. */
  resetLocal(): void {
    const rebuild = this.entries.filter((e) => e.handle && (e.scene.onLocalReset ?? 'rebuild') === 'rebuild');
    for (const entry of this.entries) this.setOn(entry, false);
    // Anything left (spawned bodies) goes too.
    for (const mesh of [...this.ctx.scene.meshes]) {
      if (mesh.physicsBody) {
        mesh.physicsBody.dispose();
        mesh.dispose();
      }
    }
    for (const entry of this.entries) if (!entry.scene.toggle || rebuild.includes(entry)) this.setOn(entry, true);
  }

  /** Networked: the server restarted and has already removed every body. */
  afterServerReset(): void {
    for (const entry of this.entries) {
      const policy = entry.scene.onServerReset ?? 'rebuild';
      if (policy === 'keep') continue;
      const wasOn = entry.handle !== null;
      if (wasOn) this.setOn(entry, false, true);
      if (!entry.scene.toggle || (policy === 'rebuild' && wasOn)) this.setOn(entry, true);
    }
  }

  private setOn(entry: Entry, on: boolean, bodiesGone = false): void {
    if (entry.handle) {
      if (bodiesGone) {
        try { entry.handle.dispose(); } catch { /* bodies already removed */ }
      } else {
        entry.handle.dispose();
      }
      entry.handle = null;
    }
    if (on) entry.handle = entry.scene.create(this.ctx);
    this.refresh(entry);
  }

  private refresh(entry: Entry): void {
    for (const b of entry.controlButtons) b.remove();
    entry.controlButtons = [];
    const { toggle } = entry.scene;
    if (entry.toggleButton && toggle) entry.toggleButton.textContent = `${toggle.label}: ${entry.handle ? 'ON' : 'OFF'}`;
    // Controls go right after the scene's place in the panel.
    let after: Element = entry.anchor;
    for (const control of entry.handle?.controls ?? []) {
      const b = button(control.label(), control.color, control.title);
      b.addEventListener('click', () => {
        control.onClick();
        b.textContent = control.label();
      });
      after.after(b);
      after = b;
      entry.controlButtons.push(b);
    }
  }
}
