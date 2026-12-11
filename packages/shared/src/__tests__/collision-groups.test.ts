import { describe, it, expect, beforeAll } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { packGroups, groupsInteract, validBodyUpdates, applyBodyUpdates } from '../collision-groups.js';

beforeAll(async () => {
  await RAPIER.init();
});

describe('packGroups and groupsInteract', () => {
  it('puts memberships in the high 16 bits and the collide mask in the low 16, using bits 0-15 of each', () => {
    expect(packGroups(0b0100, 0b0011) >>> 0).toBe(0x00040003);
    expect(packGroups() >>> 0).toBe(0xFFFFFFFF);
    expect(packGroups(0x12340001, 0xFFFF0002) >>> 0).toBe(0x00010002);
    expect(packGroups(-1, -1) >>> 0).toBe(0xFFFFFFFF);
  });

  it('two colliders interact when each is in a group the other collides with, as Rapier decides it', () => {
    const one = packGroups(0b01, 0b10), two = packGroups(0b10, 0b01), oneWay = packGroups(0b10, 0b100);
    expect(groupsInteract(one, two)).toBe(true);
    expect(groupsInteract(one, oneWay)).toBe(false); // one collides with oneWay's group, but not the other way
    expect(groupsInteract(packGroups(), packGroups(0x8000, 0x8000))).toBe(true);
    expect(groupsInteract(packGroups(0b01, 0b01), packGroups(0b10, 0b10))).toBe(false);
  });
});

describe('validBodyUpdates', () => {
  it('keeps the three known fields and drops anything else', () => {
    expect(validBodyUpdates({ isTrigger: false, filterMembershipMask: 4, filterCollideMask: -1, id: 'x' })).toEqual({ isTrigger: false, filterMembershipMask: 4, filterCollideMask: -1 });
    expect(validBodyUpdates({})).toEqual({});
  });

  it.each([
    [null, /must be an object/], ['x', /must be an object/], [{ isTrigger: 'yes' }, /isTrigger/],
    [{ filterMembershipMask: 1.5 }, /filterMembershipMask/], [{ filterCollideMask: Number.NaN }, /filterCollideMask/], [{ filterCollideMask: '3' }, /filterCollideMask/],
  ])('refuses %j', (updates, message) => {
    expect(() => validBodyUpdates(updates)).toThrow(RangeError);
    expect(() => validBodyUpdates(updates)).toThrow(message);
  });
});

describe('applyBodyUpdates', () => {
  function setup() {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    const floorBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0));
    const floor = world.createCollider(RAPIER.ColliderDesc.cuboid(5, 0.5, 5), floorBody);
    const ballBody = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 0.5, 0));
    const ball = world.createCollider(RAPIER.ColliderDesc.ball(0.5), ballBody);
    const groups = (c: RAPIER.Collider) => [c.collisionGroups() >>> 16, c.collisionGroups() & 0xFFFF];
    const settle = () => { for (let i = 0; i < 300 && !ballBody.isSleeping(); i++) world.step(); };
    return { world, floor, ball, ballBody, groups, settle };
  }

  it('changes only what the update names: one mask keeps the other, and a trigger change keeps both', () => {
    const w = setup();
    applyBodyUpdates([w.floor], { filterMembershipMask: 0b100 });
    expect(w.groups(w.floor)).toEqual([0b100, 0xFFFF]);
    applyBodyUpdates([w.floor], { filterCollideMask: 0x10003 });
    expect(w.groups(w.floor)).toEqual([0b100, 0b11]);
    applyBodyUpdates([w.floor], { isTrigger: true });
    expect(w.floor.isSensor()).toBe(true);
    expect(w.groups(w.floor)).toEqual([0b100, 0b11]);
    applyBodyUpdates([w.floor], { filterMembershipMask: 0b1 });
    expect(w.floor.isSensor()).toBe(true);
    expect(w.groups(w.ball)).toEqual([0xFFFF, 0xFFFF]); // not in the list: untouched
  });

  it.each([
    ['the floor becomes a trigger', { isTrigger: true }],
    ['the floor leaves the groups the ball collides with', { filterCollideMask: 0 }],
  ])('a ball asleep on a floor falls when %s', (_label, updates) => {
    const w = setup();
    w.settle();
    expect(w.ballBody.isSleeping()).toBe(true);
    applyBodyUpdates([w.floor], updates);
    for (let i = 0; i < 60; i++) w.world.step();
    expect(w.ballBody.translation().y).toBeLessThan(-1);
  });
});
