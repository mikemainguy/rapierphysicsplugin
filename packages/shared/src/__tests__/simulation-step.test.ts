/**
 * The shared step and collision-pair loop on a real Rapier world: which of
 * Havok's five events a pair gets on each step, and in which order its two
 * sides are reported.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { stepSimulation, drainCollisionPairs } from '../simulation-step.js';
import type { Steppable } from '../simulation-step.js';
import type { CollisionEventType } from '../types.js';

beforeAll(async () => {
  await RAPIER.init();
});

function setup(gravityY = -9.81) {
  const world = new RAPIER.World({ x: 0, y: gravityY, z: 0 });
  const s: Steppable = { world, eventQueue: new RAPIER.EventQueue(true), kinematicVelocities: new Map(), forcedBodies: new Set(), pendingColliders: new Map() };
  const names = new Map<number, string>();
  const active = new Set<string>();
  const add = (name: string, desc: RAPIER.RigidBodyDesc, shape: RAPIER.ColliderDesc, y: number) => {
    const body = world.createRigidBody(desc.setTranslation(0, y, 0));
    const collider = world.createCollider(shape.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS), body);
    names.set(collider.handle, name);
    return { body, collider };
  };
  /** One step; returns its events as "TYPE a>b". */
  const step = (): string[] => {
    const events: string[] = [];
    stepSimulation(s, () => {});
    drainCollisionPairs(world, s.eventQueue, active, (c) => names.get(c.handle), (type: CollisionEventType, pair) => events.push(`${type} ${pair.a}>${pair.b}`));
    return events;
  };
  return { world, s, names, active, add, step };
}

describe('drainCollisionPairs', () => {
  it('a pair starts once, continues once on every later step it touches, and finishes once', () => {
    const w = setup();
    // The ground is created first, so it has the lower handle; the ball must still be reported first.
    w.add('ground', RAPIER.RigidBodyDesc.fixed(), RAPIER.ColliderDesc.cuboid(5, 0.5, 5), -0.5);
    const ball = w.add('ball', RAPIER.RigidBodyDesc.dynamic(), RAPIER.ColliderDesc.ball(0.5), 0.6);

    const perStep: string[][] = [];
    for (let i = 0; i < 30; i++) perStep.push(w.step());
    const first = perStep.findIndex((e) => e.length > 0);
    expect(first).toBeGreaterThan(0); // it falls for a few steps first
    expect(perStep[first]).toEqual(['COLLISION_STARTED ball>ground']); // and no CONTINUED on the same step
    for (const later of perStep.slice(first + 1)) expect(later).toEqual(['COLLISION_CONTINUED ball>ground']);
    expect(w.active.size).toBe(1);

    // Lift the ball well clear and hold it there.
    w.world.gravity = { x: 0, y: 0, z: 0 };
    ball.body.setTranslation({ x: 0, y: 5, z: 0 }, true);
    ball.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    expect(w.step()).toEqual(['COLLISION_FINISHED ball>ground']);
    expect(w.active.size).toBe(0);
    for (let i = 0; i < 3; i++) expect(w.step()).toEqual([]);
  });

  it('two bodies that can both move are reported lower handle first', () => {
    const w = setup(0);
    w.add('first', RAPIER.RigidBodyDesc.dynamic(), RAPIER.ColliderDesc.ball(0.5), 0);
    w.add('second', RAPIER.RigidBodyDesc.dynamic(), RAPIER.ColliderDesc.ball(0.5), 0.9);
    expect(w.step()).toEqual(['COLLISION_STARTED first>second']);
  });

  it('a sensor gives TRIGGER_ENTERED and TRIGGER_EXITED, once each, and never a collision event', () => {
    const w = setup(0);
    w.add('zone', RAPIER.RigidBodyDesc.fixed(), RAPIER.ColliderDesc.cuboid(1, 1, 1).setSensor(true), 0);
    const ball = w.add('ball', RAPIER.RigidBodyDesc.dynamic(), RAPIER.ColliderDesc.ball(0.5), 0);
    expect(w.step()).toEqual(['TRIGGER_ENTERED ball>zone']);
    for (let i = 0; i < 3; i++) expect(w.step()).toEqual([]);
    expect(w.active.size).toBe(0);
    ball.body.setTranslation({ x: 0, y: 10, z: 0 }, true);
    expect(w.step()).toEqual(['TRIGGER_EXITED ball>zone']);
    expect(w.step()).toEqual([]);
  });

  it('a touching pair whose collider is removed is forgotten, with no further events', () => {
    const w = setup();
    w.add('ground', RAPIER.RigidBodyDesc.fixed(), RAPIER.ColliderDesc.cuboid(5, 0.5, 5), -0.5);
    const ball = w.add('ball', RAPIER.RigidBodyDesc.dynamic(), RAPIER.ColliderDesc.ball(0.5), 0.5);
    for (let i = 0; i < 10; i++) w.step();
    expect(w.active.size).toBe(1);
    w.world.removeRigidBody(ball.body);
    expect(w.step()).toEqual([]);
    expect(w.active.size).toBe(0);
  });

  it('a touching pair whose collider no longer belongs to anything is forgotten, with no further events', () => {
    const w = setup();
    w.add('ground', RAPIER.RigidBodyDesc.fixed(), RAPIER.ColliderDesc.cuboid(5, 0.5, 5), -0.5);
    const ball = w.add('ball', RAPIER.RigidBodyDesc.dynamic(), RAPIER.ColliderDesc.ball(0.5), 0.5);
    for (let i = 0; i < 10; i++) w.step();
    expect(w.active.size).toBe(1);
    w.names.delete(ball.collider.handle); // still touching in Rapier, but nobody's
    expect(w.step()).toEqual([]);
    expect(w.active.size).toBe(0);
    expect(w.step()).toEqual([]);
  });
});

describe('stepSimulation', () => {
  it('moves kinematic bodies by their velocity, clears the step\'s forces, and lets queries see new colliders', () => {
    const w = setup(0);
    const mover = w.add('mover', RAPIER.RigidBodyDesc.kinematicPositionBased(), RAPIER.ColliderDesc.ball(0.5), 0);
    w.s.kinematicVelocities.set(mover.body.handle, { lin: { x: 6, y: 0, z: 0 }, ang: { x: 0, y: 0, z: 0 } });
    const pushed = w.add('pushed', RAPIER.RigidBodyDesc.dynamic(), RAPIER.ColliderDesc.ball(0.5), 10);
    pushed.body.addForce({ x: 0, y: 60, z: 0 }, true);
    w.s.forcedBodies.add(pushed.body.handle);
    w.s.pendingColliders.set(pushed.collider.handle, pushed.collider);

    let fluidCalls = 0;
    stepSimulation(w.s, () => { fluidCalls++; });
    expect(fluidCalls).toBe(1);
    expect(mover.body.translation().x).toBeCloseTo(6 / 60, 5);
    const afterOne = pushed.body.linvel().y;
    expect(afterOne).toBeGreaterThan(0); // the force acted for this step
    expect(w.s.forcedBodies.size).toBe(0);
    expect(w.s.pendingColliders.size).toBe(0);

    stepSimulation(w.s, () => {});
    expect(pushed.body.linvel().y).toBeCloseTo(afterOne, 6); // and not for the next
    expect(mover.body.translation().x).toBeCloseTo(12 / 60, 5);
  });
});
