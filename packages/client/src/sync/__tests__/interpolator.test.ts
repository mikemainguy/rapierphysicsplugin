import { describe, it, expect, beforeEach } from 'vitest';
import { Interpolator, extrapolateBodyState } from '../interpolator.js';
import type { BodyState } from '@rapierphysicsplugin/shared';

function makeState(id: string, x: number, y: number, z: number, vx = 0, vy = 0, vz = 0): BodyState {
  return {
    id,
    position: { x, y, z },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    linVel: { x: vx, y: vy, z: vz },
    angVel: { x: 0, y: 0, z: 0 },
  };
}

describe('Interpolator', () => {
  let interpolator: Interpolator;

  beforeEach(() => {
    // Use 0ms render delay for deterministic testing
    interpolator = new Interpolator(0);
  });

  it('should return null for unknown bodies', () => {
    expect(interpolator.getInterpolatedState('unknown', Date.now())).toBeNull();
  });

  it('should return earliest state when render time is before all snapshots', () => {
    interpolator.addSnapshot('body1', makeState('body1', 0, 0, 0), 1000);
    interpolator.addSnapshot('body1', makeState('body1', 10, 0, 0), 2000);

    const state = interpolator.getInterpolatedState('body1', 500);
    expect(state).not.toBeNull();
    expect(state!.position.x).toBeCloseTo(0);
  });

  it('should interpolate between two snapshots', () => {
    interpolator.addSnapshot('body1', makeState('body1', 0, 0, 0), 1000);
    interpolator.addSnapshot('body1', makeState('body1', 10, 0, 0), 2000);

    // Midpoint
    const state = interpolator.getInterpolatedState('body1', 1500);
    expect(state).not.toBeNull();
    // Hermite interpolation at t=0.5 with zero velocities should give midpoint
    expect(state!.position.x).toBeCloseTo(5, 0);
  });

  it('should extrapolate after last snapshot', () => {
    interpolator.addSnapshot('body1', makeState('body1', 0, 0, 0, 10, 0, 0), 1000);

    // 0.1 seconds after the last snapshot
    const state = interpolator.getInterpolatedState('body1', 1100);
    expect(state).not.toBeNull();
    // Should move in the x direction due to velocity
    expect(state!.position.x).toBeGreaterThan(0);
  });

  it('should interpolate rotation via slerp', () => {
    const state1: BodyState = {
      id: 'body1',
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 }, // identity
      linVel: { x: 0, y: 0, z: 0 },
      angVel: { x: 0, y: 0, z: 0 },
    };
    const state2: BodyState = {
      id: 'body1',
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0.7071, z: 0, w: 0.7071 }, // 90deg around Y
      linVel: { x: 0, y: 0, z: 0 },
      angVel: { x: 0, y: 0, z: 0 },
    };

    interpolator.addSnapshot('body1', state1, 1000);
    interpolator.addSnapshot('body1', state2, 2000);

    const result = interpolator.getInterpolatedState('body1', 1500);
    expect(result).not.toBeNull();

    // Quaternion magnitude should be ~1
    const q = result!.rotation;
    const mag = Math.sqrt(q.x ** 2 + q.y ** 2 + q.z ** 2 + q.w ** 2);
    expect(mag).toBeCloseTo(1, 2);
  });

  it('should remove a body', () => {
    interpolator.addSnapshot('body1', makeState('body1', 0, 0, 0), 1000);
    interpolator.removeBody('body1');
    expect(interpolator.getInterpolatedState('body1', 1000)).toBeNull();
  });

  it('should clear all data', () => {
    interpolator.addSnapshot('body1', makeState('body1', 0, 0, 0), 1000);
    interpolator.addSnapshot('body2', makeState('body2', 5, 5, 5), 1000);
    interpolator.clear();
    expect(interpolator.getInterpolatedState('body1', 1000)).toBeNull();
    expect(interpolator.getInterpolatedState('body2', 1000)).toBeNull();
  });

  describe('extrapolation', () => {
    const moving = makeState('b', 0, 0, 0, 10, 0, 0);

    it('moves forward monotonically and never pulls back toward the last snapshot', () => {
      let prev = -Infinity;
      for (let ms = 0; ms <= 1000; ms += 10) {
        const x = extrapolateBodyState(moving, ms / 1000).position.x;
        expect(x).toBeGreaterThanOrEqual(prev - 1e-9);
        prev = x;
      }
    });

    it('holds at v * 0.25 once the velocity has decayed (after 0.5 s)', () => {
      expect(extrapolateBodyState(moving, 0.5).position.x).toBeCloseTo(2.5, 6);
      expect(extrapolateBodyState(moving, 2).position.x).toBeCloseTo(2.5, 6);
      expect(extrapolateBodyState(moving, 2).linVel.x).toBe(0);
    });

    it('matches the integral of the decaying velocity before 0.5 s', () => {
      // 10 * (0.25 - 0.25²) = 1.875
      expect(extrapolateBodyState(moving, 0.25).position.x).toBeCloseTo(1.875, 6);
      expect(extrapolateBodyState(moving, 0.25).linVel.x).toBeCloseTo(5, 6);
    });
  });

  describe('sample stats', () => {
    it('samples the body with the most recent snapshot, not the first one seen', () => {
      interpolator.addSnapshot('resting', makeState('resting', 0, 0, 0), 1000);
      interpolator.addSnapshot('moving', makeState('moving', 0, 0, 0), 1000);
      interpolator.addSnapshot('moving', makeState('moving', 1, 0, 0), 5000);

      interpolator.resetStats();
      interpolator.getInterpolatedState('resting', 4000);
      interpolator.getInterpolatedState('moving', 4000);

      const stats = interpolator.getStats();
      expect(stats.sampleBodyId).toBe('moving');
      expect(stats.sampleBufferNewest).toBe(5000);
      expect(stats.sampleRenderTime - stats.sampleBufferNewest).toBe(-1000);
      expect(stats.sampleT).toBeCloseTo(0.75, 6);
    });

    it('keeps the first body when no later body has newer data', () => {
      interpolator.addSnapshot('a', makeState('a', 0, 0, 0), 2000);
      interpolator.addSnapshot('b', makeState('b', 0, 0, 0), 1000);

      interpolator.resetStats();
      interpolator.getInterpolatedState('a', 3000);
      interpolator.getInterpolatedState('b', 3000);

      expect(interpolator.getStats().sampleBodyId).toBe('a');
    });
  });
});
