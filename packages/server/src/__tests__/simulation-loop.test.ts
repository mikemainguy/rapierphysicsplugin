import { describe, it, expect, vi, afterEach } from 'vitest';
import { SimulationLoop } from '../simulation-loop.js';
import type { Room } from '../room.js';
import type { Logger } from '../logger.js';

function spyLogger() {
  const errors: Array<[unknown, string | undefined]> = [];
  const logger: Logger = {
    trace: () => {}, debug: () => {}, info: () => {}, warn: () => {},
    error: ((obj: unknown, msg?: string) => { errors.push([obj, msg]); }) as Logger['error'],
    isLevelEnabled: () => true,
  };
  return { logger, errors };
}

describe('SimulationLoop', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs ticks at the fixed timestep', async () => {
    vi.useFakeTimers();
    const room = { id: 'r', tick: vi.fn() } as unknown as Room;
    const loop = new SimulationLoop(room);
    loop.start();
    await vi.advanceTimersByTimeAsync(100);
    loop.stop();
    expect((room.tick as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(3);
  });

  it('stops the room and logs instead of throwing when a tick fails', async () => {
    vi.useFakeTimers();
    const { logger, errors } = spyLogger();
    const room = { id: 'bad', tick: vi.fn(() => { throw new Error('rapier exploded'); }) } as unknown as Room;
    const loop = new SimulationLoop(room, logger);
    loop.start();

    // With no catch, the throw escapes the interval callback and Vitest reports an unhandled error.
    await vi.advanceTimersByTimeAsync(100);

    expect(loop.isRunning).toBe(false);
    expect((room.tick as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0][1]).toBe('room tick failed; simulation stopped');
    expect(errors[0][0]).toMatchObject({ roomId: 'bad' });
  });
});
