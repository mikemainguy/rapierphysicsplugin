import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@babylonjs/core', () => {
  class Vector3 {
    constructor(public x = 0, public y = 0, public z = 0) {}
  }
  class Quaternion {
    constructor(public x = 0, public y = 0, public z = 0, public w = 1) {}
  }
  class Observable {
    add = vi.fn();
    notifyObservers = vi.fn();
  }
  return { Vector3, Quaternion, Observable };
});

vi.mock('@dimforge/rapier3d-compat', () => ({}));

function makeRapier() {
  return {
    Vector3: class { constructor(public x = 0, public y = 0, public z = 0) {} },
    Quaternion: class { constructor(public x = 0, public y = 0, public z = 0, public w = 1) {} },
    World: class {
      gravity = { x: 0, y: -9.81, z: 0 };
      timestep = 1 / 60;
      step = vi.fn();
      free = vi.fn();
    },
    EventQueue: class {
      free = vi.fn();
    },
  } as any;
}

describe('RapierPlugin migration API', () => {
  let RapierPlugin: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    const mod = await import('../plugin.js');
    RapierPlugin = mod.RapierPlugin;
  });

  describe('bodyToId / getBodyId / getBodyById round-trip', () => {
    it('registers and retrieves body by id', () => {
      const rapier = makeRapier();
      const plugin = new RapierPlugin(rapier);
      const body = { id: 'test' } as any;

      plugin.registerBodyId('body-1', body);

      expect(plugin.getBodyId(body)).toBe('body-1');
      expect(plugin.getBodyById('body-1')).toBe(body);
      expect(plugin.bodyToId.get(body)).toBe('body-1');
    });

    it('unregisters body from both maps', () => {
      const rapier = makeRapier();
      const plugin = new RapierPlugin(rapier);
      const body = { id: 'test' } as any;

      plugin.registerBodyId('body-1', body);
      plugin.unregisterBodyId('body-1');

      expect(plugin.getBodyId(body)).toBeUndefined();
      expect(plugin.getBodyById('body-1')).toBeUndefined();
    });

    it('returns undefined for unknown body/id', () => {
      const rapier = makeRapier();
      const plugin = new RapierPlugin(rapier);

      expect(plugin.getBodyId({} as any)).toBeUndefined();
      expect(plugin.getBodyById('nonexistent')).toBeUndefined();
    });

    it('clears bodyToId on dispose', () => {
      const rapier = makeRapier();
      const plugin = new RapierPlugin(rapier);
      const body = {} as any;

      plugin.registerBodyId('body-1', body);
      plugin.dispose();

      expect(plugin.bodyToId.size).toBe(0);
      expect(plugin.bodyIdToPhysicsBody.size).toBe(0);
    });
  });

  describe('lifecycle stubs', () => {
    it('startSimulation is a no-op', () => {
      const rapier = makeRapier();
      const plugin = new RapierPlugin(rapier);
      expect(() => plugin.startSimulation()).not.toThrow();
    });

    it('simulationRunning returns true', () => {
      const rapier = makeRapier();
      const plugin = new RapierPlugin(rapier);
      expect(plugin.simulationRunning).toBe(true);
    });

    it('onSimulationReset stores callback and resetSimulation fires it', () => {
      const rapier = makeRapier();
      const plugin = new RapierPlugin(rapier);
      const cb = vi.fn();

      plugin.onSimulationReset(cb);
      expect(cb).not.toHaveBeenCalled();

      plugin.resetSimulation();
      expect(cb).toHaveBeenCalledOnce();
    });

    it('fires multiple reset callbacks', () => {
      const rapier = makeRapier();
      const plugin = new RapierPlugin(rapier);
      const cb1 = vi.fn();
      const cb2 = vi.fn();

      plugin.onSimulationReset(cb1);
      plugin.onSimulationReset(cb2);
      plugin.resetSimulation();

      expect(cb1).toHaveBeenCalledOnce();
      expect(cb2).toHaveBeenCalledOnce();
    });
  });

  describe('diagnostic stubs', () => {
    it('totalBodyCount returns bodyToRigidBody size', () => {
      const rapier = makeRapier();
      const plugin = new RapierPlugin(rapier);
      expect(plugin.totalBodyCount).toBe(0);

      plugin.bodyToRigidBody.set({} as any, {} as any);
      expect(plugin.totalBodyCount).toBe(1);
    });

    it('getClientId returns null', () => {
      const rapier = makeRapier();
      const plugin = new RapierPlugin(rapier);
      expect(plugin.getClientId()).toBeNull();
    });

    it('bytesSent returns 0', () => {
      const rapier = makeRapier();
      const plugin = new RapierPlugin(rapier);
      expect(plugin.bytesSent).toBe(0);
    });

    it('bytesReceived returns 0', () => {
      const rapier = makeRapier();
      const plugin = new RapierPlugin(rapier);
      expect(plugin.bytesReceived).toBe(0);
    });
  });
});
