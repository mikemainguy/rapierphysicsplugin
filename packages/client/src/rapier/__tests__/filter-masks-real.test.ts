/**
 * Collision filter masks through Babylon's public API with real Rapier.
 *
 * Expected results were measured on Babylon's Havok plugin (2026-12-11): for
 * masks within bits 0–15 the two engines agree in every case here. Havok has
 * 32 groups and Rapier 16, so a mask that relies on bits 16–31 cannot work;
 * the plugin warns once, and the last block records what happens instead.
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  NullEngine, Scene, Vector3, Quaternion, TransformNode, PhysicsBody, PhysicsMotionType,
  PhysicsShapeBox, PhysicsShapeSphere, PhysicsRaycastResult,
} from '@babylonjs/core';
import type { PhysicsShape, IRaycastQuery } from '@babylonjs/core';
import type { PhysicsEngine } from '@babylonjs/core/Physics/v2/physicsEngine';
import { RapierPlugin } from '../plugin.js';
import type { RapierPluginOptions } from '../plugin.js';
import { losesHighBits } from '../filter-masks.js';

beforeAll(async () => {
  await RAPIER.init();
});

const scenes: Array<{ scene: Scene; engine: NullEngine }> = [];
afterEach(() => {
  for (const { scene, engine } of scenes.splice(0)) { scene.dispose(); engine.dispose(); }
  vi.restoreAllMocks();
});

type Masks = { membership?: number; collide?: number };

function world(gravityY = 0, options: RapierPluginOptions = {}) {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const plugin = new RapierPlugin(RAPIER, new Vector3(0, gravityY, 0), options);
  scene.enablePhysics(new Vector3(0, gravityY, 0), plugin as never);
  scenes.push({ scene, engine });
  const physics = scene.getPhysicsEngine() as PhysicsEngine;

  const body = (shape: PhysicsShape, y: number, type: PhysicsMotionType, masks: Masks) => {
    const node = new TransformNode('n', scene);
    node.position.y = y;
    node.rotationQuaternion = Quaternion.Identity();
    const b = new PhysicsBody(node, type, false, scene);
    if (masks.membership !== undefined) shape.filterMembershipMask = masks.membership;
    if (masks.collide !== undefined) shape.filterCollideMask = masks.collide;
    b.shape = shape;
    return b;
  };
  const box = (size: Vector3) => new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), size, scene);
  const step = (n = 1) => { for (let i = 0; i < n; i++) physics._step(1 / 60); };
  return { scene, plugin, physics, body, box, step };
}

/** Does a ray along −x hit a 2 m static cube at the origin with these masks? */
function rayHits(target: Masks, query: IRaycastQuery | undefined, options?: RapierPluginOptions): boolean {
  const w = world(0, options);
  w.body(w.box(new Vector3(2, 2, 2)), 0, PhysicsMotionType.STATIC, target);
  w.step();
  const result = new PhysicsRaycastResult();
  w.physics.raycastToRef(new Vector3(5, 0, 0), Vector3.Zero(), result, query);
  return result.hasHit;
}

/** Does a ball dropped onto a floor come to rest on it? */
function ballRests(ball: Masks, floor: Masks, options?: RapierPluginOptions): boolean {
  const w = world(-9.81, options);
  w.body(w.box(new Vector3(20, 1, 20)), -0.5, PhysicsMotionType.STATIC, floor);
  const b = w.body(new PhysicsShapeSphere(Vector3.Zero(), 0.5, w.scene), 2, PhysicsMotionType.DYNAMIC, ball);
  b.setMassProperties({ mass: 1 });
  w.step(120);
  return b.transformNode.position.y > 0;
}

const BIT3 = 1 << 3, BIT4 = 1 << 4, BIT5 = 1 << 5, BIT20 = 1 << 20, BIT21 = 1 << 21;

describe('filter masks within bits 0–15 behave as on Havok', () => {
  it.each<[string, Masks, IRaycastQuery | undefined, boolean]>([
    ['no masks at all', {}, undefined, true],
    ['body in group 3, ray looking for group 3', { membership: BIT3 }, { collideWith: BIT3 }, true],
    ['body in group 3, ray looking for group 4', { membership: BIT3 }, { collideWith: BIT4 }, false],
    ['body in group 3, ray looking for everything but group 3', { membership: BIT3 }, { collideWith: ~BIT3 }, false],
    ['body in every group (−1), ray looking for group 3', { membership: -1 }, { collideWith: BIT3 }, true],
    ['body with no masks, ray looking for group 3', {}, { collideWith: BIT3 }, true],
    ['body colliding with group 3, ray in group 3', { collide: BIT3 }, { membership: BIT3 }, true],
    ['body colliding with group 3, ray in group 4', { collide: BIT3 }, { membership: BIT4 }, false],
    ['body colliding with everything but group 3, ray in group 5', { collide: ~BIT3 }, { membership: BIT5 }, true],
  ])('ray: %s', (_label, target, query, hit) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(rayHits(target, query)).toBe(hit);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each<[string, Masks, Masks, boolean]>([
    ['no masks at all', {}, {}, true],
    ['ball in group 3, floor colliding with group 3', { membership: BIT3 }, { collide: BIT3 }, true],
    ['ball in group 3, floor colliding with group 4', { membership: BIT3 }, { collide: BIT4 }, false],
    ['ball colliding with 0xFFFFFFFF', { collide: 0xFFFFFFFF }, {}, true],
    ['ball colliding with everything but group 3, floor with no masks', { collide: ~BIT3 }, {}, true],
    ['ball colliding with everything but group 3, floor in group 3', { collide: ~BIT3 }, { membership: BIT3 }, false],
    ['ball with both masks 0xFFFFFFFF', { membership: 0xFFFFFFFF, collide: 0xFFFFFFFF }, {}, true],
  ])('ball on floor: %s', (_label, ball, floor, rests) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(ballRests(ball, floor)).toBe(rests);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('a mask that relies on groups 16–31 warns once', () => {
  it('which masks lose something when bits 16–31 are dropped', () => {
    for (const mask of [BIT20, BIT3 | BIT20, ~BIT20, 0xFFFF0000, 0x00010000, -65536]) expect(losesHighBits(mask), `0x${(mask >>> 0).toString(16)}`).toBe(true);
    for (const mask of [0, 1, BIT3, 0x8000, 0xFFFF, 0xFFFFFFFF, -1, ~BIT3, 0xFFFF0001]) expect(losesHighBits(mask), `0x${(mask >>> 0).toString(16)}`).toBe(false);
  });

  it.each<[string, (w: ReturnType<typeof world>, shape: PhysicsShape) => void, RegExp]>([
    ['a shape membership mask', (_w, s) => { s.filterMembershipMask = BIT20; }, /Shape membership mask 0x00100000/],
    ['a shape collide mask', (_w, s) => { s.filterCollideMask = BIT3 | BIT20; }, /Shape collide mask 0x00100008/],
    ['a raycast collideWith mask', (w) => { w.physics.raycastToRef(new Vector3(5, 0, 0), Vector3.Zero(), new PhysicsRaycastResult(), { collideWith: BIT20 }); }, /Raycast collideWith mask 0x00100000/],
    ['a raycast membership mask', (w) => { w.physics.raycastToRef(new Vector3(5, 0, 0), Vector3.Zero(), new PhysicsRaycastResult(), { membership: ~BIT20 }); }, /Raycast membership mask 0xFFEFFFFF/],
  ])('%s', (_label, use, message) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const w = world();
    const shape = w.box(new Vector3(2, 2, 2));
    w.body(shape, 0, PhysicsMotionType.STATIC, {});
    w.step();
    expect(warn).not.toHaveBeenCalled();

    use(w, shape);
    expect(warn).toHaveBeenCalledTimes(1);
    const text = warn.mock.calls[0][0] as string;
    expect(text).toMatch(message);
    expect(text).toMatch(/Rapier has 16 groups.*Use bits 0–15.*Shown once; set filterMaskWarning to false/);

    // Once per plugin, whatever comes next.
    use(w, shape);
    shape.filterMembershipMask = BIT21;
    shape.filterCollideMask = BIT21;
    w.physics.raycastToRef(new Vector3(5, 0, 0), Vector3.Zero(), new PhysicsRaycastResult(), { collideWith: BIT21 });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a second plugin warns for itself; filterMaskWarning: false never warns', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const expected of [1, 2]) {
      const w = world();
      w.box(new Vector3(1, 1, 1)).filterMembershipMask = BIT20;
      expect(warn).toHaveBeenCalledTimes(expected);
    }
    const quiet = world(0, { filterMaskWarning: false });
    quiet.box(new Vector3(1, 1, 1)).filterMembershipMask = BIT20;
    quiet.physics.raycastToRef(new Vector3(5, 0, 0), Vector3.Zero(), new PhysicsRaycastResult(), { collideWith: BIT20 });
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('the mask you set is the mask you read back, all 32 bits', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const shape = world().box(new Vector3(1, 1, 1));
    shape.filterMembershipMask = BIT3 | BIT20;
    shape.filterCollideMask = ~BIT20;
    expect(shape.filterMembershipMask).toBe(BIT3 | BIT20);
    expect(shape.filterCollideMask >>> 0).toBe(~BIT20 >>> 0);
  });
});

describe('known difference from Havok: what happens with groups 16–31', () => {
  // On Havok each of these gives the other answer. They are here so that a change in what the
  // warning describes shows up, and so that mapping the bits one day has tests to turn round.
  it.each<[string, () => boolean, boolean]>([
    ['a ball whose only group is 20 falls through a floor with no masks (Havok: rests)', () => ballRests({ membership: BIT20 }, {}), false],
    ['a ball in group 20 falls through a floor colliding with group 20 (Havok: rests)', () => ballRests({ membership: BIT20 }, { collide: BIT20 }), false],
    ['a ball colliding only with group 20 falls through a floor in group 20 (Havok: rests)', () => ballRests({ collide: BIT20 }, { membership: BIT20 }), false],
    ['a ray looking for group 20 misses a body in group 20 (Havok: hits)', () => rayHits({ membership: BIT20 }, { collideWith: BIT20 }), false],
    ['a ray looking for group 20 misses a body with no masks (Havok: hits)', () => rayHits({}, { collideWith: BIT20 }), false],
    ['a ray looking for group 20 misses a body in groups 3 and 20 (Havok: hits)', () => rayHits({ membership: BIT3 | BIT20 }, { collideWith: BIT20 }), false],
    ['a ray with no masks still hits a body whose only group is 20, as on Havok', () => rayHits({ membership: BIT20 }, undefined), true],
  ])('%s', (_label, run, expected) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(run()).toBe(expected);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
