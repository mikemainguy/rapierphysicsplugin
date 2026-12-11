/**
 * Server-side mass, checked by response to impulses (Δv = J/m, ω = L/I with
 * I = m/6 for a 1 m cube), with Babylon Havok's conventions: default density
 * 1000 kg/m³, descriptor mass replaces the shape's, inertia per unit mass.
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { PhysicsWorld } from '../physics-world/index.js';
import { silentLogger } from '../logger.js';
import type { BodyDescriptor, ShapeDescriptor } from '@rapierphysicsplugin/shared';

let world: PhysicsWorld;
beforeAll(async () => { await RAPIER.init(); });
afterEach(() => world.destroy());

const cube: ShapeDescriptor = { type: 'box', params: { halfExtents: { x: 0.5, y: 0.5, z: 0.5 } } };

function add(id: string, extra: Partial<BodyDescriptor> = {}, shape: ShapeDescriptor = cube) {
  world.addBody({
    id, shape, motionType: 'dynamic',
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
    ...extra,
  });
}

/** Δv.x from a 1 N·s impulse through the body's origin. */
function linearResponse(id: string): number {
  world.applyInput({ type: 'applyImpulse', bodyId: id, data: { impulse: { x: 1, y: 0, z: 0 }, point: { x: 0, y: 0, z: 0 } } });
  world.step();
  return world.getBodyState(id)!.linVel.x;
}

/** ω_z from a 1 N·s impulse 0.5 m from the body's origin at x (L = 0.5), undamped. */
function angularResponse(id: string, x = 0): number {
  world.setBodyDamping(id, 0, 0); // measure inertia alone, without the default angular damping
  world.applyInput({ type: 'applyImpulse', bodyId: id, data: { impulse: { x: 0, y: 1, z: 0 }, point: { x: x + 0.5, y: 0, z: 0 } } });
  world.step();
  return world.getBodyState(id)!.angVel.z;
}

describe('server mass', () => {
  it('a body without a mass gets density 1000: a 1 m cube weighs 1000 kg', () => {
    world = new PhysicsWorld(RAPIER, { x: 0, y: 0, z: 0 });
    add('a');
    expect(linearResponse('a')).toBeCloseTo(1 / 1000, 6);
  });

  it('the default density can be configured', () => {
    world = new PhysicsWorld(RAPIER, { x: 0, y: 0, z: 0 }, undefined, { defaultDensity: 1 });
    add('a');
    expect(linearResponse('a')).toBeCloseTo(1, 4);
  });

  it('a descriptor mass replaces the shape\'s and scales its inertia', () => {
    world = new PhysicsWorld(RAPIER, { x: 0, y: 0, z: 0 });
    add('a', { mass: 10 });
    expect(linearResponse('a')).toBeCloseTo(0.1, 4);
    add('b', { mass: 10, position: { x: 5, y: 0, z: 0 } });
    expect(angularResponse('b', 5)).toBeCloseTo(0.5 / (10 / 6), 3);
  });

  it('a container\'s mass counts once, not once per part', () => {
    world = new PhysicsWorld(RAPIER, { x: 0, y: 0, z: 0 });
    add('c', { mass: 6 }, {
      type: 'container',
      params: { children: [{ shape: cube, translation: { x: -1, y: 0, z: 0 } }, { shape: cube, translation: { x: 1, y: 0, z: 0 } }] },
    });
    expect(linearResponse('c')).toBeCloseTo(1 / 6, 4);
  });

  it('inertia is per unit mass, as from a Babylon client', () => {
    world = new PhysicsWorld(RAPIER, { x: 0, y: 0, z: 0 });
    add('a', { mass: 10, inertia: { x: 1, y: 1, z: 1 } });
    expect(angularResponse('a')).toBeCloseTo(0.05, 4);
  });

  it('a centre of mass with no inertia keeps the shape\'s inertia (not a fixed m/6)', () => {
    world = new PhysicsWorld(RAPIER, { x: 0, y: 0, z: 0 });
    // A 2 m cube: I = m(2² + 2²)/12 = 2m/3 per axis. Impulse at the centre of mass: no spin.
    add('a', { mass: 3, centerOfMass: { x: 0, y: 0, z: 0 } }, { type: 'box', params: { halfExtents: { x: 1, y: 1, z: 1 } } });
    expect(angularResponse('a')).toBeCloseTo(0.5 / (3 * 2 / 3), 3);
  });
});

describe('server densities', () => {
  const box = (h: number, density?: number): ShapeDescriptor => ({ type: 'box', params: { halfExtents: { x: h, y: h, z: h } }, density });

  it('weights a container\'s parts by their own densities (as the client sends them)', () => {
    world = new PhysicsWorld(RAPIER, { x: 0, y: 0, z: 0 });
    // 1 m cubes at x = -1 (density 1000) and x = +1 (density 3000): centre of mass at x = 0.5.
    add('c', { mass: 4 }, {
      type: 'container',
      params: { children: [{ shape: box(0.5, 1000), translation: { x: -1, y: 0, z: 0 } }, { shape: box(0.5, 3000), translation: { x: 1, y: 0, z: 0 } }] },
    });
    // An impulse through x = 0.5 (the centre of mass) causes no spin.
    world.applyInput({ type: 'applyImpulse', bodyId: 'c', data: { impulse: { x: 0, y: 1, z: 0 }, point: { x: 0.5, y: 0, z: 0 } } });
    world.step();
    expect(Math.abs(world.getBodyState('c')!.angVel.z)).toBeLessThan(1e-6);
    expect(world.getBodyState('c')!.linVel.y).toBeCloseTo(0.25, 4);
  });

  it('a shape\'s density sets the mass when the descriptor has none', () => {
    world = new PhysicsWorld(RAPIER, { x: 0, y: 0, z: 0 });
    add('a', {}, box(0.5, 7850));
    expect(linearResponse('a')).toBeCloseTo(1 / 7850, 8);
  });

  it('logs one warning when dynamic bodies over 1000:1 touch', () => {
    const warnings: unknown[][] = [];
    const logger = { ...silentLogger, warn: (...args: unknown[]) => { warnings.push(args); } };
    world = new PhysicsWorld(RAPIER, { x: 0, y: -9.81, z: 0 }, logger as never);
    world.addBody({ id: 'ground', shape: box(10), motionType: 'static', position: { x: 0, y: -10, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } });
    add('pillow', { position: { x: 0, y: 0.5, z: 0 } }, box(0.5, 2.5));
    add('anvil', { position: { x: 0, y: 1.6, z: 0 } }, box(0.5, 7850));
    for (let i = 0; i < 60; i++) world.step();
    expect(warnings).toHaveLength(1);
    expect(warnings[0][0]).toMatchObject({ bodyIdA: expect.any(String), ratio: expect.any(Number) });
    expect(String(warnings[0][1])).toMatch(/3140:1/);
  });
});
