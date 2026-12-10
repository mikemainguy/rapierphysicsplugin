import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { createConsoleLogger, defaultLogger, silentLogger, type Logger } from '../logger.js';
import { PhysicsWorld } from '../physics-world/index.js';
import { RoomManager } from '../room-manager.js';
import { PhysicsServer } from '../server.js';

function spyLogger(enabled: string[] = ['trace', 'debug', 'info', 'warn', 'error']): Logger & { calls: Array<[string, unknown, string?]> } {
  const calls: Array<[string, unknown, string?]> = [];
  const fn = (level: string) => (obj: unknown, msg?: string) => { calls.push([level, obj, msg]); };
  return {
    calls,
    trace: fn('trace'),
    debug: fn('debug'),
    info: fn('info'),
    warn: fn('warn'),
    error: fn('error'),
    isLevelEnabled: (level: string) => enabled.includes(level),
  };
}

describe('createConsoleLogger', () => {
  afterEach(() => vi.restoreAllMocks());

  it('drops messages below its level and writes those at or above it', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const log = createConsoleLogger('info');
    log.debug({ a: 1 }, 'hidden');
    log.info({ a: 2 }, 'shown');
    log.warn('plain message');

    expect(debug).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith('[info] shown', { a: 2 });
    expect(warn).toHaveBeenCalledWith('[warn] plain message');
  });

  it('reports which levels are enabled', () => {
    const log = createConsoleLogger('warn');
    expect(log.isLevelEnabled('debug')).toBe(false);
    expect(log.isLevelEnabled('info')).toBe(false);
    expect(log.isLevelEnabled('warn')).toBe(true);
    expect(log.isLevelEnabled('error')).toBe(true);
    expect(log.isLevelEnabled('nonsense')).toBe(false);
  });

  it('the default logger is silent below warn', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    defaultLogger.debug({}, 'x');
    defaultLogger.info({}, 'x');
    expect(debug).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(defaultLogger.isLevelEnabled('warn')).toBe(true);
  });

  it('the silent logger writes nothing at any level', () => {
    const spies = (['debug', 'info', 'warn', 'error'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    silentLogger.error({}, 'x');
    silentLogger.warn('x');
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    expect(silentLogger.isLevelEnabled('error')).toBe(false);
  });
});

describe('logger injection', () => {
  beforeAll(async () => {
    await RAPIER.init();
  });

  const box = {
    id: 'box',
    shape: { type: 'box' as const, params: { halfExtents: { x: 0.5, y: 0.5, z: 0.5 } } },
    motionType: 'dynamic' as const,
    position: { x: 0, y: 1, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
  };

  it('PhysicsWorld sends body debug logs to the injected logger', () => {
    const log = spyLogger();
    const world = new PhysicsWorld(RAPIER, undefined, log);
    world.addBody(box);
    world.destroy();
    expect(log.calls).toContainEqual(['debug', expect.objectContaining({ bodyId: 'box' }), 'addBody']);
  });

  it('skips trace-only work when trace is disabled', () => {
    const log = spyLogger(['info', 'warn', 'error']);
    const world = new PhysicsWorld(RAPIER, undefined, log);
    world.addBody({ ...box, id: 'k', motionType: 'kinematic' });
    world.setBodyPosition('k', { x: 1, y: 1, z: 0 });
    world.step();
    world.destroy();
    expect(log.calls.filter(([level]) => level === 'trace')).toEqual([]);
  });

  it('RoomManager passes its logger to rooms', () => {
    const log = spyLogger();
    const manager = new RoomManager(RAPIER, log);
    const room = manager.createRoom('r1');
    room.addBody(box);
    manager.destroyRoom('r1');
    expect(log.calls).toContainEqual(['info', { roomId: 'r1' }, 'room created']);
    expect(log.calls).toContainEqual(['debug', expect.objectContaining({ bodyId: 'box' }), 'addBody']);
  });

  it('PhysicsServer uses the logger from its options', async () => {
    const log = spyLogger();
    const server = new PhysicsServer(RAPIER, { logger: log });
    await server.start(0);
    server.stop();
    expect(log.calls).toContainEqual(['info', expect.objectContaining({ port: expect.any(Number) }), 'physics server listening']);
  });
});
