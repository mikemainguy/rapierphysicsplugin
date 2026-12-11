/**
 * Kinematic velocities and body damping on the server: the same shared code
 * as the client (see the client's animated-damping-real.test.ts for the Havok
 * comparison), driven by descriptors and inputs.
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { PhysicsWorld } from '../physics-world/index.js';
import type { BodyDescriptor } from '@rapierphysicsplugin/shared';

let world: PhysicsWorld;
beforeAll(async () => { await RAPIER.init(); });
afterEach(() => world?.destroy());

const identity = { x: 0, y: 0, z: 0, w: 1 };
const v = (x: number, y: number, z: number) => ({ x, y, z });
const steps = (n: number) => { for (let i = 0; i < n; i++) world.step(); };
const state = (id: string) => world.getBodyState(id)!;

function add(id: string, motionType: BodyDescriptor['motionType'], x = 0, extra: Partial<BodyDescriptor> = {}) {
  world.addBody({
    id, motionType, position: v(x, 0, 0), rotation: identity, mass: motionType === 'dynamic' ? 1 : undefined,
    shape: { type: 'box', params: { halfExtents: v(0.5, 0.5, 0.5) } }, ...extra,
  });
}

describe('server kinematic velocity', () => {
  it('a kinematic body with a velocity ignores gravity', () => {
    world = new PhysicsWorld(RAPIER, v(0, -9.81, 0));
    add('k', 'kinematic');
    world.setBodyVelocity('k', v(1, 0, 0));
    steps(60);
    expect(state('k').position.x).toBeCloseTo(1, 3); // Havok 1.0000
    expect(state('k').position.y).toBeCloseTo(0, 4);
  });

  it('a kinematic body moves at its velocity and pushes a dynamic body', () => {
    world = new PhysicsWorld(RAPIER, v(0, 0, 0));
    add('k', 'kinematic', -2);
    world.addBody({ id: 'ball', motionType: 'dynamic', position: v(0, 0, 0), rotation: identity, mass: 1, shape: { type: 'sphere', params: { radius: 0.5 } } });
    world.applyInput({ type: 'setVelocity', bodyId: 'k', data: { linVel: v(3, 0, 0) } });
    steps(60);
    expect(state('k').position.x).toBeCloseTo(1, 3); // Havok 1.0000 (was -2)
    expect(state('k').position.y).toBeCloseTo(0, 4);
    expect(state('k').linVel.x).toBeCloseTo(3, 3);
    expect(state('ball').position.x).toBeGreaterThan(1.9);
  });

  it('setAngularVelocity input turns it; a zero velocity stops it; setPosition replaces the velocity', () => {
    world = new PhysicsWorld(RAPIER, v(0, 0, 0));
    add('k', 'kinematic');
    world.applyInput({ type: 'setAngularVelocity', bodyId: 'k', data: { angVel: v(0, 2, 0) } });
    steps(30);
    const q = state('k').rotation;
    expect(2 * Math.atan2(q.y, q.w)).toBeCloseTo(1, 3); // Havok yaw 1.0000
    world.applyInput({ type: 'setAngularVelocity', bodyId: 'k', data: { angVel: v(0, 0, 0) } });
    world.setBodyVelocity('k', v(3, 0, 0));
    steps(30);
    expect(state('k').position.x).toBeCloseTo(1.5, 3);
    world.applyInput({ type: 'setPosition', bodyId: 'k', data: { position: v(0, 0, 0) } });
    steps(30);
    expect(state('k').position.x).toBeCloseTo(0, 4);
  });

  it('reset drops kinematic velocities', () => {
    world = new PhysicsWorld(RAPIER, v(0, 0, 0));
    add('k', 'kinematic');
    world.setBodyVelocity('k', v(3, 0, 0));
    steps(10);
    world.reset([{ id: 'k', motionType: 'kinematic', position: v(0, 0, 0), rotation: identity, shape: { type: 'box', params: { halfExtents: v(0.5, 0.5, 0.5) } } }]);
    steps(30);
    expect(state('k').position.x).toBe(0);
  });
});

describe('server damping', () => {
  const spin = (id: string) => state(id).angVel.y;

  it('bodies start with angular damping 0.1 and no linear damping, as in Havok', () => {
    world = new PhysicsWorld(RAPIER, v(0, 0, 0));
    add('b', 'dynamic');
    world.setBodyVelocity('b', v(4, 0, 0), v(0, 4, 0));
    steps(360);
    expect(state('b').linVel.x).toBeCloseTo(4, 3);
    expect(spin('b')).toBeGreaterThan(2.15); // Havok 2.19 after 6 s (was 4.00)
    expect(spin('b')).toBeLessThan(2.23);
  });

  it('damping in the descriptor is applied', () => {
    world = new PhysicsWorld(RAPIER, v(0, 0, 0));
    add('free', 'dynamic', 0, { angularDamping: 0 });
    add('slow', 'dynamic', 5, { linearDamping: 0.5, angularDamping: 0.5 });
    world.setBodyVelocity('free', v(0, 0, 0), v(0, 4, 0));
    world.setBodyVelocity('slow', v(0, 4, 0), v(0, 4, 0));
    steps(60);
    expect(spin('free')).toBeCloseTo(4, 3);
    expect(spin('slow')).toBeCloseTo(2.42, 1); // Havok 2.4210
    expect(state('slow').linVel.y).toBeCloseTo(2.42, 1);
  });

  it('the setDamping input changes either part and leaves the other; bad values are ignored', () => {
    world = new PhysicsWorld(RAPIER, v(0, 0, 0));
    add('b', 'dynamic');
    world.applyInput({ type: 'setDamping', bodyId: 'b', data: { angularDamping: 0 } });
    world.applyInput({ type: 'setDamping', bodyId: 'b', data: { linearDamping: 0.5 } });
    world.applyInput({ type: 'setDamping', bodyId: 'b', data: { linearDamping: -1, angularDamping: Number.NaN } });
    world.applyInput({ type: 'setDamping', bodyId: 'nope', data: { linearDamping: 1 } });
    world.setBodyVelocity('b', v(4, 0, 0), v(0, 4, 0));
    steps(60);
    expect(spin('b')).toBeCloseTo(4, 3);
    expect(state('b').linVel.x).toBeCloseTo(2.42, 1);
  });
});
