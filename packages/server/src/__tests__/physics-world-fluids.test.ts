/**
 * Fluids and one-step forces on the server (same shared code as the client;
 * see the client's fluids-real.test.ts for the physics).
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { PhysicsWorld } from '../physics-world/index.js';
import { Room } from '../room.js';
import { silentLogger } from '../logger.js';
import { Density, MessageType } from '@rapierphysicsplugin/shared';
import type { BodyDescriptor, SetFluidMessage } from '@rapierphysicsplugin/shared';

let world: PhysicsWorld;
beforeAll(async () => { await RAPIER.init(); });
afterEach(() => world?.destroy());

const G = 9.81;
const identity = { x: 0, y: 0, z: 0, w: 1 };
const box = (h: number, density?: number): BodyDescriptor['shape'] => ({ type: 'box', params: { halfExtents: { x: h, y: h, z: h } }, density });

function dynamic(id: string, y: number, density: number, extra: Partial<BodyDescriptor> = {}) {
  world.addBody({ id, shape: box(0.5, density), motionType: 'dynamic', position: { x: 0, y, z: 0 }, rotation: identity, ...extra });
}

function pool(id = 'pool') {
  world.addBody({
    id, motionType: 'static', isTrigger: true, position: { x: 0, y: -10, z: 0 }, rotation: identity,
    shape: { type: 'box', params: { halfExtents: { x: 100, y: 10, z: 100 } } },
  });
}

describe('server forces last one step', () => {
  it('applyForce once moves a body like Babylon/Havok: Δv = F dt / m, then no more', () => {
    world = new PhysicsWorld(RAPIER, { x: 0, y: 0, z: 0 });
    dynamic('b', 0, 1000); // 1000 kg
    world.applyInput({ type: 'applyForce', bodyId: 'b', data: { force: { x: 60000, y: 0, z: 0 } } });
    for (let i = 0; i < 60; i++) world.step();
    expect(world.getBodyState('b')!.linVel.x).toBeCloseTo(1, 3); // was 60
  });
});

describe('server fluids', () => {
  it('oak floats 75% under water in a region', () => {
    world = new PhysicsWorld(RAPIER, { x: 0, y: -G, z: 0 }, silentLogger);
    pool();
    world.setFluidRegion('pool', { density: Density.WATER });
    dynamic('oak', 1, Density.OAK);
    for (let i = 0; i < 600; i++) world.step();
    expect(world.getBodyState('oak')!.position.y - 0.5).toBeCloseTo(-0.75, 2);
  });

  it('a region set before its body is added still applies', () => {
    world = new PhysicsWorld(RAPIER, { x: 0, y: -G, z: 0 }, silentLogger);
    world.setFluidRegion('pool', { density: Density.WATER });
    pool();
    dynamic('oak', 1, Density.OAK);
    for (let i = 0; i < 600; i++) world.step();
    expect(world.getBodyState('oak')!.position.y - 0.5).toBeCloseTo(-0.75, 2);
  });

  it('air drag from the fluidMedium option; a body can opt out', () => {
    world = new PhysicsWorld(RAPIER, { x: 0, y: -G, z: 0 }, silentLogger, { fluidMedium: { density: Density.AIR } });
    dynamic('feathers', 1000, Density.FEATHERS);
    dynamic('free', 1000, Density.FEATHERS, { position: { x: 10, y: 1000, z: 0 } });
    world.setFluidDrag('free', false);
    for (let i = 0; i < 600; i++) world.step();
    const terminal = Math.sqrt((2 * (2.5 - Density.AIR) * G) / (Density.AIR * 1.05 * 1));
    expect(-world.getBodyState('feathers')!.linVel.y).toBeCloseTo(terminal, 1);
    expect(-world.getBodyState('free')!.linVel.y).toBeCloseTo(10 * G, 0);
  });
});

describe('set_fluid messages', () => {
  it('a room applies valid settings and rejects invalid ones', () => {
    const room = new Room('r', RAPIER, { x: 0, y: -G, z: 0 }, silentLogger);
    world = (room as unknown as { physicsWorld: PhysicsWorld }).physicsWorld;
    room.setFluid({ type: MessageType.SET_FLUID, target: 'medium', settings: { density: Density.AIR, velocity: { x: 3, y: 0, z: 0 } } });
    expect(world.getFluidMedium()).toEqual({ density: Density.AIR, velocity: { x: 3, y: 0, z: 0 }, damping: undefined });
    const bad: unknown[] = [
      { type: MessageType.SET_FLUID, target: 'medium', settings: { density: -1 } },
      { type: MessageType.SET_FLUID, target: 'medium', settings: { density: Number.NaN } },
      { type: MessageType.SET_FLUID, target: 'region', bodyId: 'p', settings: { density: 1000, velocity: { x: 'fast' } } },
      { type: MessageType.SET_FLUID, target: 'drag', bodyId: 'p', settings: { dragCoefficient: Infinity } },
      { type: MessageType.SET_FLUID, target: 'drag', settings: false },
      { type: MessageType.SET_FLUID, target: 'gravity', settings: null },
    ];
    for (const m of bad) expect(() => room.setFluid(m as SetFluidMessage)).toThrow(RangeError);
    room.setFluid({ type: MessageType.SET_FLUID, target: 'medium', settings: null });
    expect(world.getFluidMedium()).toBeNull();
  });
});
