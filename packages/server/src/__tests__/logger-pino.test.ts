import { describe, it, expect, beforeAll } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import pino from 'pino';
import type { Logger } from '../logger.js';
import { PhysicsServer } from '../server.js';
import { RoomManager } from '../room-manager.js';

interface PinoRecord {
  level: number;
  msg: string;
  [key: string]: unknown;
}

/** A pino logger that writes JSON lines into an array instead of stdout. */
function capturingPino(level: string) {
  const records: PinoRecord[] = [];
  const stream = { write: (line: string) => { records.push(JSON.parse(line)); } };
  // Typed as Logger: this assignment is the compile-time check that pino fits.
  const logger: Logger = pino({ level }, stream);
  return { logger, records };
}

const PINO_LEVEL = { trace: 10, debug: 20, info: 30, warn: 40, error: 50 } as const;

describe('pino as the server logger', () => {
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

  it('is accepted by PhysicsServer and receives its info records as JSON', async () => {
    const { logger, records } = capturingPino('info');
    const server = new PhysicsServer(RAPIER, { logger });
    await server.start(0);
    server.stop();

    expect(records).toContainEqual(expect.objectContaining({
      level: PINO_LEVEL.info,
      msg: 'physics server listening',
      port: expect.any(Number),
    }));
  });

  it('carries structured fields through at debug level', () => {
    const { logger, records } = capturingPino('debug');
    const manager = new RoomManager(RAPIER, logger);
    manager.createRoom('r1').addBody(box);
    manager.destroyRoom('r1');

    expect(records).toContainEqual(expect.objectContaining({ level: PINO_LEVEL.info, msg: 'room created', roomId: 'r1' }));
    expect(records).toContainEqual(expect.objectContaining({
      level: PINO_LEVEL.debug,
      msg: 'addBody',
      bodyId: 'box',
      characterController: false,
      colliders: 1,
    }));
  });

  it('drops records below its level, including trace-gated diagnostics', () => {
    const { logger, records } = capturingPino('info');
    const manager = new RoomManager(RAPIER, logger);
    const room = manager.createRoom('r2');
    room.addBody({ ...box, id: 'k', motionType: 'kinematic' });
    room.tick();
    manager.destroyRoom('r2');

    expect(records.length).toBeGreaterThan(0);
    expect(records.every((r) => r.level >= PINO_LEVEL.info)).toBe(true);
  });

  it('emits trace diagnostics when pino is at trace', () => {
    const { logger, records } = capturingPino('trace');
    const manager = new RoomManager(RAPIER, logger);
    const room = manager.createRoom('r3');
    room.tick();
    manager.destroyRoom('r3');

    expect(records).toContainEqual(expect.objectContaining({
      level: PINO_LEVEL.trace,
      msg: 'tick inputs',
      roomId: 'r3',
      tick: 0,
    }));
  });

  it('serialises errors passed as the err field', () => {
    const { logger, records } = capturingPino('error');
    logger.error({ err: new Error('boom') }, 'failed');
    const rec = records[0] as PinoRecord & { err: { message: string; stack: string } };
    expect(rec.msg).toBe('failed');
    expect(rec.err.message).toBe('boom');
    expect(rec.err.stack).toContain('Error: boom');
  });
});
