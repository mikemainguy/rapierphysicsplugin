/**
 * Named densities on real Rapier through Babylon's API: mass = volume × density,
 * parts of a container weighted by their own material, the one-time warning
 * for extreme mass ratios, and densities carried to the server.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  NullEngine, Scene, Vector3, Quaternion, TransformNode, PhysicsBody, PhysicsMotionType, PhysicsShapeType,
  PhysicsShapeBox, PhysicsShapeSphere, PhysicsShapeContainer,
} from '@babylonjs/core';
import type { PhysicsShape } from '@babylonjs/core';
import { Density } from '@rapierphysicsplugin/shared';
import type { ContainerShapeParams } from '@rapierphysicsplugin/shared';
import { RapierPlugin } from '../plugin.js';
import type { RapierPluginOptions } from '../plugin.js';
import { shapeInfoToDescriptor } from '../../networked/body-ops.js';

let engine: NullEngine;
let scene: Scene;
let plugin: RapierPlugin;

beforeAll(async () => {
  await RAPIER.init();
  engine = new NullEngine();
});
afterAll(() => engine.dispose());

function fresh(options?: RapierPluginOptions, gravity = new Vector3(0, -9.81, 0)) {
  scene = new Scene(engine);
  plugin = new RapierPlugin(RAPIER, gravity, options);
  scene.enablePhysics(gravity, plugin as never);
}
afterEach(() => {
  scene?.dispose();
  vi.restoreAllMocks();
});

const step = (n = 1) => {
  for (let i = 0; i < n; i++) (scene.getPhysicsEngine() as unknown as { _step(dt: number): void })._step(1 / 60);
};

const cube = (size = 1) => new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(size, size, size), scene);

function body(name: string, shape: PhysicsShape, position: Vector3, type = PhysicsMotionType.DYNAMIC): PhysicsBody {
  const node = new TransformNode(name, scene);
  node.position.copyFrom(position);
  const b = new PhysicsBody(node, type, false, scene);
  b.shape = shape;
  return b;
}

describe('mass from volume × named density', () => {
  it('a 1 m steel cube weighs 7850 kg; a 0.5 m radius water sphere 523.6 kg', () => {
    fresh();
    const steel = cube();
    steel.density = Density.STEEL;
    expect(body('steel', steel, new Vector3(0, 5, 0)).getMassProperties().mass).toBeCloseTo(7850, 1);
    const water = new PhysicsShapeSphere(Vector3.Zero(), 0.5, scene);
    water.density = Density.WATER;
    expect(body('water', water, new Vector3(5, 5, 0)).getMassProperties().mass).toBeCloseTo((4 / 3) * Math.PI * 0.125 * 1000, 1);
  });

  it('a steel-headed oak hammer balances towards the head', () => {
    fresh();
    const head = cube(0.2); // 0.008 m³ × 7850 = 62.8 kg, centred at x = 0.5
    head.density = Density.STEEL;
    const handle = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(1, 0.05, 0.05), scene); // 0.0025 m³ × 750 = 1.875 kg at x = 0
    handle.density = Density.OAK;
    const hammer = new PhysicsShapeContainer(scene);
    hammer.addChild(handle);
    hammer.addChild(head, new Vector3(0.5, 0, 0));
    const p = body('hammer', hammer, new Vector3(0, 5, 0)).getMassProperties();
    expect(p.mass).toBeCloseTo(62.8 + 1.875, 2);
    expect(p.centerOfMass!.x).toBeCloseTo((0.5 * 62.8) / (62.8 + 1.875), 3);
  });
});

describe('mass ratio warning', () => {
  function steelOnFeathers(options?: RapierPluginOptions) {
    fresh(options);
    body('ground', cube(20), new Vector3(0, -10, 0), PhysicsMotionType.STATIC); // top at y = 0
    const pillow = cube();
    pillow.density = Density.FEATHERS; // 2.5 kg
    body('pillow', pillow, new Vector3(0, 0.5, 0));
    const anvil = cube();
    anvil.density = Density.STEEL; // 7850 kg: ratio 3140:1
    body('anvil', anvil, new Vector3(0, 1.6, 0));
    return vi.spyOn(console, 'warn').mockImplementation(() => {});
  }

  it('warns once, naming both bodies, when dynamic bodies over 1000:1 touch', () => {
    const warn = steelOnFeathers();
    step(60);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/"anvil".*"pillow"|"pillow".*"anvil"/);
    expect(String(warn.mock.calls[0][0])).toMatch(/3140:1/);
  });

  it('can be turned off, or given another limit', () => {
    const off = steelOnFeathers({ massRatioWarning: false });
    step(60);
    expect(off).not.toHaveBeenCalled();
    scene.dispose();
    vi.restoreAllMocks();
    const high = steelOnFeathers({ massRatioWarning: 5000 });
    step(60);
    expect(high).not.toHaveBeenCalled();
  });

  it('ignores static bodies, which count as infinitely heavy', () => {
    fresh();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ground = cube(20);
    ground.density = Density.LEAD;
    body('ground', ground, new Vector3(0, -10, 0), PhysicsMotionType.STATIC);
    const pillow = cube();
    pillow.density = Density.FEATHERS;
    body('pillow', pillow, new Vector3(0, 0.6, 0));
    step(60);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('networked mode', () => {
  it('sends each part\'s density (or the container\'s) to the server', () => {
    fresh();
    const head = cube(0.2);
    head.density = Density.STEEL;
    const handle = cube(0.1);
    const hammer = new PhysicsShapeContainer(scene);
    hammer.density = Density.OAK;
    hammer.addChild(handle);
    hammer.addChild(head, new Vector3(0.5, 0, 0));
    const state = {
      compoundChildren: plugin.compoundChildren,
      shapeDensityMap: plugin.shapeDensityMap,
      shapeParamsCache: new Map([
        [head, { type: PhysicsShapeType.BOX, options: { extents: new Vector3(0.2, 0.2, 0.2) } }],
        [handle, { type: PhysicsShapeType.BOX, options: { extents: new Vector3(0.1, 0.1, 0.1) } }],
      ]),
    };
    const wire = shapeInfoToDescriptor({ type: PhysicsShapeType.CONTAINER, options: {} }, state as never, hammer)!;
    const parts = (wire.params as ContainerShapeParams).children.map((c) => c.shape.density);
    expect(parts).toEqual([Density.OAK, Density.STEEL]);

    const single = cube();
    single.density = Density.RUBBER;
    const singleState = { shapeDensityMap: plugin.shapeDensityMap };
    expect(shapeInfoToDescriptor({ type: PhysicsShapeType.BOX, options: { extents: new Vector3(1, 1, 1) } }, singleState as never, single)!.density)
      .toBe(Density.RUBBER);
  });
});
