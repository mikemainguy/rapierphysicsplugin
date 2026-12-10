/**
 * Constraints on the server: the same shared joints as the client (see the
 * client's constraints-real.test.ts for the Havok comparison), driven by
 * descriptors and networked updates.
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { PhysicsWorld } from '../physics-world/index.js';
import type { BodyDescriptor, ConstraintDescriptor } from '@rapierphysicsplugin/shared';

let world: PhysicsWorld | null = null;
beforeAll(async () => { await RAPIER.init(); });
afterEach(() => { world?.destroy(); world = null; });

type V3 = { x: number; y: number; z: number };
const identity = { x: 0, y: 0, z: 0, w: 1 };
const v = (x: number, y: number, z: number): V3 => ({ x, y, z });
const w = () => world!;
const steps = (seconds: number) => { for (let i = 0; i < Math.round(seconds * 60); i++) w().step(); };
const pos = (id: string) => w().getBodyState(id)!.position;
const dist = (a: V3, b: V3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

function add(id: string, at: V3, motion: BodyDescriptor['motionType'] = 'dynamic', half = 0.5) {
  w().addBody({
    id, motionType: motion, position: at, rotation: identity,
    shape: { type: 'box', params: { halfExtents: v(half, half, half) } },
    mass: motion === 'dynamic' ? 1 : undefined,
  });
}
const constraint = (c: Partial<ConstraintDescriptor> & Pick<ConstraintDescriptor, 'type'>): ConstraintDescriptor =>
  ({ id: 'c', bodyIdA: 'a', bodyIdB: 'b', ...c });

describe('server constraints', () => {
  it('distance is a rod (a body starting 1 m below is pushed out to 2 m)', () => {
    world = new PhysicsWorld(RAPIER, v(0, -9.81, 0));
    add('a', v(0, 5, 0), 'static', 0.1);
    add('b', v(0, 4, 0), 'dynamic', 0.1);
    w().addConstraint(constraint({ type: 'distance', maxDistance: 2 }));
    steps(0.5);
    expect(dist(pos('b'), v(0, 5, 0))).toBeCloseTo(2, 2);
  });

  it('six-DOF: limits limit and unlisted axes are free', () => {
    world = new PhysicsWorld(RAPIER, v(0, -9.81, 0));
    add('a', v(0, 5, 0), 'static', 0.1);
    add('b', v(0, 5, 0), 'dynamic', 0.25);
    w().addConstraint(constraint({ type: 'six_dof', axisA: v(0, 1, 0), axisB: v(0, 1, 0), limits: [{ axis: 0, minLimit: -1, maxLimit: 0 }] }));
    w().setBodyVelocity('b', v(1, 0, 0));
    steps(1);
    expect(pos('b').y).toBeCloseTo(4, 2);
    expect(pos('b').x).toBeCloseTo(1, 1);
  });

  it('spring (as the client sends it: six-DOF with a soft distance limit) hangs like Havok', () => {
    world = new PhysicsWorld(RAPIER, v(0, -9.81, 0));
    add('a', v(0, 10, 0), 'static');
    add('b', v(0, 7, 0));
    w().addConstraint(constraint({ type: 'six_dof', axisA: v(0, 1, 0), axisB: v(0, 1, 0), limits: [{ axis: 6, minLimit: 1, maxLimit: 5, stiffness: 5, damping: 2 }] }));
    steps(4);
    expect(10 - pos('b').y).toBeGreaterThan(5.94 * 0.97); // Havok 5.94
    expect(10 - pos('b').y).toBeLessThan(5.94 * 1.05);
  });

  it('slider turns about its axis', () => {
    world = new PhysicsWorld(RAPIER, v(0, 0, 0));
    add('a', v(0, 0, 0), 'static', 0.1);
    add('b', v(1, 0, 0));
    w().addConstraint(constraint({ type: 'slider', pivotB: v(-1, 0, 0), axisA: v(1, 0, 0), axisB: v(1, 0, 0) }));
    w().setBodyVelocity('b', v(0, 0, 0), v(5, 0, 0));
    steps(0.5);
    expect(w().getBodyState('b')!.angVel.x).toBeGreaterThan(4);
  });

  it.each([[undefined, false], [true, true]] as const)('collision %s: jointed bodies collide = %s', (collision, collides) => {
    world = new PhysicsWorld(RAPIER, v(0, -9.81, 0));
    add('a', v(0, 5, 0), 'static');
    add('b', v(0.5, 5, 0));
    w().addConstraint(constraint({ type: 'ball_and_socket', pivotA: v(0.25, 0, 0), pivotB: v(-0.25, 0, 0), collision }));
    steps(1);
    if (collides) expect(Math.abs(pos('b').x)).toBeGreaterThan(0.1);
    else expect(Math.abs(pos('b').x)).toBeLessThan(0.05);
  });

  it('enabled: false lets go and true rebuilds the joint (this used to do nothing on the server)', () => {
    world = new PhysicsWorld(RAPIER, v(0, -9.81, 0));
    add('a', v(0, 5, 0), 'static');
    add('b', v(2, 5, 0));
    w().addConstraint(constraint({ type: 'ball_and_socket', pivotB: v(-2, 0, 0) }));
    w().updateConstraint('c', { enabled: false });
    steps(0.5);
    expect(pos('b').x).toBeCloseTo(2, 2);
    expect(pos('b').y).toBeLessThan(4);
    w().updateConstraint('c', { enabled: true });
    steps(0.5);
    expect(dist(pos('b'), v(0, 5, 0))).toBeCloseTo(2, 1);
  });

  it('motor updates: no max force does nothing; with one the hinge turns at its target; then friction stops it', () => {
    world = new PhysicsWorld(RAPIER, v(0, 0, 0));
    add('a', v(0, 0, 0), 'static');
    add('b', v(0, 0, 0));
    w().addConstraint(constraint({ type: 'hinge', axisA: v(0, 1, 0), axisB: v(0, 1, 0) }));
    w().updateConstraint('c', { axisUpdates: [{ axis: 3, motorType: 1, motorTarget: 3 }] });
    steps(0.25);
    expect(Math.abs(w().getBodyState('b')!.angVel.y)).toBeLessThan(1e-3);
    w().updateConstraint('c', { axisUpdates: [{ axis: 3, motorMaxForce: 1000 }] });
    steps(0.25);
    expect(Math.abs(w().getBodyState('b')!.angVel.y)).toBeCloseTo(3, 1);
    w().updateConstraint('c', { axisUpdates: [{ axis: 3, motorType: 0, friction: 1 }] });
    steps(1);
    expect(Math.abs(w().getBodyState('b')!.angVel.y)).toBeLessThan(1e-3);
  });

  it('bookkeeping: duplicate ids and missing bodies throw, unknown ids are ignored, remove frees the body', () => {
    world = new PhysicsWorld(RAPIER, v(0, -9.81, 0));
    add('a', v(0, 5, 0), 'static');
    add('b', v(2, 5, 0));
    expect(w().addConstraint(constraint({ type: 'ball_and_socket', pivotB: v(-2, 0, 0) }))).toBe('c');
    expect(w().hasConstraint('c')).toBe(true);
    expect(() => w().addConstraint(constraint({ type: 'ball_and_socket' }))).toThrow(/already exists/);
    expect(() => w().addConstraint(constraint({ id: 'c2', bodyIdB: 'nope', type: 'hinge' }))).toThrow(/not found/);
    expect(() => w().updateConstraint('nope', { enabled: false })).not.toThrow();
    w().removeConstraint('c');
    expect(w().hasConstraint('c')).toBe(false);
    steps(0.5);
    expect(pos('b').x).toBeCloseTo(2, 2);
    expect(pos('b').y).toBeLessThan(4);
  });
});
