import { describe, it, expect, beforeAll } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { packGroups, groupsInteract, validBodyUpdates, applyBodyUpdates, descriptorWithUpdates } from '../collision-groups.js';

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
    expect(validBodyUpdates({ massProperties: { mass: 0, centerOfMass: { x: 1, y: 2, z: 3, w: 9 }, colour: 'red' } })).toEqual({ massProperties: { mass: 0, centerOfMass: { x: 1, y: 2, z: 3 } } });
    expect(validBodyUpdates({ material: { friction: 0, restitutionCombine: 4, colour: 'red' } })).toEqual({ material: { friction: 0, restitutionCombine: 4 } });
  });

  it.each([
    [null, /must be an object/], ['x', /must be an object/], [{ isTrigger: 'yes' }, /isTrigger/],
    [{ filterMembershipMask: 1.5 }, /filterMembershipMask/], [{ filterCollideMask: Number.NaN }, /filterCollideMask/], [{ filterCollideMask: '3' }, /filterCollideMask/],
  ])('refuses %j', (updates, message) => {
    expect(() => validBodyUpdates(updates)).toThrow(RangeError);
    expect(() => validBodyUpdates(updates)).toThrow(message);
  });
});

describe('descriptorWithUpdates', () => {
  const base = { id: 'b', shape: { type: 'sphere' as const, params: { radius: 1 } }, motionType: 'static' as const, position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, friction: 0.2, restitution: 0.1, frictionCombine: 2, restitutionCombine: 3 };

  it('returns a new descriptor and leaves the old one alone', () => {
    const next = descriptorWithUpdates(base, { isTrigger: true, filterCollideMask: 4 });
    expect(next).toEqual({ ...base, isTrigger: true, filterCollideMask: 4 });
    expect(base).not.toHaveProperty('isTrigger');
    expect('material' in next).toBe(false);
  });

  it('a material replaces the values it names, keeps the others, and drops combine modes it does not name', () => {
    expect(descriptorWithUpdates(base, { material: { friction: 0.9 } })).toEqual({ ...base, friction: 0.9, frictionCombine: undefined, restitutionCombine: undefined });
    expect(descriptorWithUpdates(base, { material: { restitution: 0.5, restitutionCombine: 4 } })).toMatchObject({ friction: 0.2, restitution: 0.5, restitutionCombine: 4 });
    expect(descriptorWithUpdates(base, { material: { friction: 0.9 } })).not.toHaveProperty('frictionCombine');
  });

  it('mass properties replace the old ones whole: a field they leave out is removed', () => {
    const heavy = { ...base, mass: 9, centerOfMass: { x: 1, y: 0, z: 0 }, inertia: { x: 1, y: 1, z: 1 } };
    const next = descriptorWithUpdates(heavy, { massProperties: { mass: 2, inertia: { x: 3, y: 3, z: 3 } } });
    expect(next).toMatchObject({ mass: 2, inertia: { x: 3, y: 3, z: 3 } });
    expect(next).not.toHaveProperty('centerOfMass');
    expect('massProperties' in next).toBe(false);
    expect(heavy.mass).toBe(9);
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
    applyBodyUpdates(RAPIER, [w.floor], { filterMembershipMask: 0b100 });
    expect(w.groups(w.floor)).toEqual([0b100, 0xFFFF]);
    applyBodyUpdates(RAPIER, [w.floor], { filterCollideMask: 0x10003 });
    expect(w.groups(w.floor)).toEqual([0b100, 0b11]);
    applyBodyUpdates(RAPIER, [w.floor], { isTrigger: true });
    expect(w.floor.isSensor()).toBe(true);
    expect(w.groups(w.floor)).toEqual([0b100, 0b11]);
    applyBodyUpdates(RAPIER, [w.floor], { filterMembershipMask: 0b1 });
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
    applyBodyUpdates(RAPIER, [w.floor], updates);
    for (let i = 0; i < 60; i++) w.world.step();
    expect(w.ballBody.translation().y).toBeLessThan(-1);
  });
});
