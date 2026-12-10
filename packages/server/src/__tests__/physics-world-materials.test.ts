/**
 * Friction and restitution on the server, from body descriptors, combined as
 * Babylon does (see the client's materials-real.test.ts for the Havok values).
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { PhysicsWorld } from '../physics-world/index.js';
import { silentLogger } from '../logger.js';
import { CombineMode } from '@rapierphysicsplugin/shared';
import type { BodyDescriptor } from '@rapierphysicsplugin/shared';

let world: PhysicsWorld;
beforeAll(async () => { await RAPIER.init(); });
afterEach(() => world.destroy());

const identity = { x: 0, y: 0, z: 0, w: 1 };

function setup(groundExtra: Partial<BodyDescriptor> = {}, logger = silentLogger) {
  world = new PhysicsWorld(RAPIER, { x: 0, y: -9.81, z: 0 }, logger as never);
  world.addBody({
    id: 'ground', motionType: 'static', position: { x: 0, y: -0.5, z: 0 }, rotation: identity,
    shape: { type: 'box', params: { halfExtents: { x: 100, y: 0.5, z: 10 } } }, ...groundExtra,
  });
}

/** Rebound speed / impact speed of a ball dropped 2 m. */
function bounce(ballExtra: Partial<BodyDescriptor>): number {
  world.addBody({
    id: 'ball', motionType: 'dynamic', position: { x: 0, y: 2.5, z: 0 }, rotation: identity,
    shape: { type: 'sphere', params: { radius: 0.5 } }, ...ballExtra,
  });
  let vin = 0;
  let vout = 0;
  for (let i = 0; i < 120; i++) {
    const before = world.getBodyState('ball')!.linVel.y;
    world.step();
    const v = world.getBodyState('ball')!.linVel.y;
    if (vin === 0 && v > before + 1e-3) vin = -before;
    if (vin !== 0) vout = Math.max(vout, v);
  }
  return vout / vin;
}

/** Deceleration / g of a box sliding at 5 m/s. */
function slide(boxExtra: Partial<BodyDescriptor>): number {
  world.addBody({
    id: 'box', motionType: 'dynamic', position: { x: -50, y: 0.5, z: 0 }, rotation: identity,
    shape: { type: 'box', params: { halfExtents: { x: 0.5, y: 0.5, z: 0.5 } } }, ...boxExtra,
  });
  for (let i = 0; i < 10; i++) world.step();
  world.applyInput({ type: 'setVelocity', bodyId: 'box', data: { linVel: { x: 5, y: 0, z: 0 } } });
  world.step();
  const v0 = world.getBodyState('box')!.linVel.x;
  for (let i = 0; i < 15; i++) world.step();
  return (v0 - world.getBodyState('box')!.linVel.x) / (15 / 60) / 9.81;
}

describe('server materials', () => {
  it('restitution combines by maximum by default', () => {
    setup();
    expect(bounce({ restitution: 0.8 })).toBeCloseTo(0.8, 2); // was 0.400 (average)
  });

  it('friction combines by minimum by default', () => {
    setup({ friction: 0.2 });
    expect(slide({ friction: 1.0 })).toBeCloseTo(0.2, 2); // was 0.6
  });

  it('follows combine modes in the descriptor', () => {
    setup({ restitution: 0.5, restitutionCombine: CombineMode.MULTIPLY });
    expect(bounce({ restitution: 0.8, restitutionCombine: CombineMode.MULTIPLY })).toBeCloseTo(0.4, 2);
  });

  it('logs one warning for modes Rapier combines differently', () => {
    const warnings: unknown[][] = [];
    setup({ restitution: 0.2 }, { ...silentLogger, warn: (...args: unknown[]) => { warnings.push(args); } });
    bounce({ restitution: 0.8, restitutionCombine: CombineMode.ARITHMETIC_MEAN });
    expect(warnings).toHaveLength(1);
    expect(warnings[0][0]).toMatchObject({ property: 'restitution' });
    expect(String(warnings[0][1])).toMatch(/arithmetic mean.*maximum/);
  });
});
