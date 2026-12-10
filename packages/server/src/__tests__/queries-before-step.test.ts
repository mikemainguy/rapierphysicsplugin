import { describe, it, expect, beforeAll } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import type { BodyDescriptor } from '@rapierphysicsplugin/shared';
import { PhysicsWorld } from '../physics-world/index.js';
import { silentLogger } from '../logger.js';

/**
 * Rapier answers queries from its broad phase, which is built and updated only
 * by world.step(). These tests cover queries made before the first step and
 * queries for bodies added since the last step.
 */
describe('queries before a physics step', () => {
  beforeAll(async () => {
    await RAPIER.init();
  });

  const rot = { x: 0, y: 0, z: 0, w: 1 };
  const sphere = { type: 'sphere' as const, params: { radius: 0.25 } };
  const box = (id: string, x: number, extra: Partial<BodyDescriptor> = {}): BodyDescriptor => ({
    id,
    shape: { type: 'box', params: { halfExtents: { x: 0.5, y: 0.5, z: 0.5 } } },
    motionType: 'static',
    position: { x, y: 0, z: 0 },
    rotation: rot,
    ...extra,
  });

  const world = () => new PhysicsWorld(RAPIER, undefined, silentLogger);

  describe('on a world that has never stepped', () => {
    it('point proximity on an empty world returns no hit instead of crashing Rapier', () => {
      const w = world();
      expect(w.pointProximity({ queryId: 1, position: { x: 0, y: 0, z: 0 }, maxDistance: 2 })).toEqual({ queryId: 1, hit: false });
      w.destroy();
    });

    it('point proximity finds a body added before any step, and the world keeps working', () => {
      const w = world();
      w.addBody(box('t', 3));
      const res = w.pointProximity({ queryId: 1, position: { x: 1.5, y: 0, z: 0 }, maxDistance: 2 });
      expect(res).toMatchObject({ hit: true, hitBodyId: 't' });
      expect(res.distance).toBeCloseTo(1, 4);

      expect(() => w.step()).not.toThrow();
      expect(w.pointProximity({ queryId: 2, position: { x: 1.5, y: 0, z: 0 }, maxDistance: 2 })).toMatchObject({ hit: true, hitBodyId: 't' });
      w.destroy();
    });

    it('shape cast finds a body added before any step', () => {
      const w = world();
      w.addBody(box('t', 3));
      const res = w.shapeCast({ queryId: 1, shape: sphere, startPosition: { x: 0, y: 0, z: 0 }, endPosition: { x: 6, y: 0, z: 0 }, rotation: rot });
      expect(res).toMatchObject({ hit: true, hitBodyId: 't' });
      // Sphere surface (r=0.25) reaches the box face (x=2.5) after 2.25 of 6 units.
      expect(res.fraction).toBeCloseTo(2.25 / 6, 3);
      w.destroy();
    });

    it('shape proximity finds a body added before any step', () => {
      const w = world();
      w.addBody(box('t', 3));
      const res = w.shapeProximity({ queryId: 1, shape: sphere, position: { x: 2, y: 0, z: 0 }, rotation: rot, maxDistance: 1 });
      expect(res).toMatchObject({ hit: true, hitBodyId: 't' });
      expect(res.distance).toBeCloseTo(0.25, 4);
      expect(() => w.step()).not.toThrow();
      w.destroy();
    });
  });

  describe('for bodies added since the last step', () => {
    function steppedWithOld() {
      const w = world();
      w.addBody(box('old', -10));
      w.step();
      return w;
    }

    it('point proximity picks the nearer of old and new bodies', () => {
      const w = steppedWithOld();
      w.addBody(box('new', 3));
      expect(w.pointProximity({ queryId: 1, position: { x: 1.5, y: 0, z: 0 }, maxDistance: 20 })).toMatchObject({ hit: true, hitBodyId: 'new' });
      expect(w.pointProximity({ queryId: 2, position: { x: -8, y: 0, z: 0 }, maxDistance: 20 })).toMatchObject({ hit: true, hitBodyId: 'old' });
      w.destroy();
    });

    it('shape cast stops at the first body, new or old', () => {
      const w = steppedWithOld();
      w.addBody(box('new', 3));
      const toward = w.shapeCast({ queryId: 1, shape: sphere, startPosition: { x: 0, y: 0, z: 0 }, endPosition: { x: 6, y: 0, z: 0 }, rotation: rot });
      expect(toward).toMatchObject({ hit: true, hitBodyId: 'new' });
      const away = w.shapeCast({ queryId: 2, shape: sphere, startPosition: { x: 0, y: 0, z: 0 }, endPosition: { x: -12, y: 0, z: 0 }, rotation: rot });
      expect(away).toMatchObject({ hit: true, hitBodyId: 'old' });
      w.destroy();
    });

    it('respects ignoreBodyId for new bodies', () => {
      const w = steppedWithOld();
      w.addBody(box('new', 3));
      expect(w.pointProximity({ queryId: 1, position: { x: 1.5, y: 0, z: 0 }, maxDistance: 2, ignoreBodyId: 'new' })).toMatchObject({ hit: false });
      expect(w.shapeCast({ queryId: 2, shape: sphere, startPosition: { x: 0, y: 0, z: 0 }, endPosition: { x: 6, y: 0, z: 0 }, rotation: rot, ignoreBodyId: 'new' })).toMatchObject({ hit: false });
      w.destroy();
    });

    it('a new body out of range is not reported', () => {
      const w = steppedWithOld();
      w.addBody(box('new', 3));
      expect(w.pointProximity({ queryId: 1, position: { x: 0, y: 0, z: 0 }, maxDistance: 1 })).toMatchObject({ hit: false });
      w.destroy();
    });

    it('a removed body is not reported', () => {
      const w = steppedWithOld();
      w.addBody(box('new', 3));
      w.removeBody('new');
      expect(w.pointProximity({ queryId: 1, position: { x: 1.5, y: 0, z: 0 }, maxDistance: 2 })).toMatchObject({ hit: false });
      w.destroy();
    });
  });

  describe('after removing bodies without stepping', () => {
    it('does not crash when the only body was removed', () => {
      const w = world();
      w.addBody(box('only', 3));
      w.step();
      w.removeBody('only');
      expect(w.pointProximity({ queryId: 1, position: { x: 1.5, y: 0, z: 0 }, maxDistance: 2 })).toEqual({ queryId: 1, hit: false });
      expect(() => w.step()).not.toThrow();
      w.destroy();
    });

    it('never reports a removed body, and finds the remaining one', () => {
      const w = world();
      w.addBody(box('near', 3));
      w.addBody(box('far', -3));
      w.step();
      w.removeBody('near');
      expect(w.pointProximity({ queryId: 1, position: { x: 1.5, y: 0, z: 0 }, maxDistance: 10 })).toMatchObject({ hit: true, hitBodyId: 'far' });
      w.destroy();
    });
  });

  it('queries keep working after a reset (startSimulation path)', () => {
    const w = world();
    w.addBody(box('t', 3));
    w.reset([box('t', 3)]);
    expect(w.pointProximity({ queryId: 1, position: { x: 1.5, y: 0, z: 0 }, maxDistance: 2 })).toMatchObject({ hit: true, hitBodyId: 't' });
    expect(() => w.step()).not.toThrow();
    w.destroy();
  });
});
