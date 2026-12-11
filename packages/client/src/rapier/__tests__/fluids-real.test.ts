/**
 * Fluid drag and buoyancy on real Rapier through Babylon's API, checked
 * against textbook physics:
 * - terminal speed v = sqrt(2 m g / (ρ C_d A)) in air or water;
 * - a floating body sinks to the depth where the displaced fluid weighs as
 *   much as it does (oak, 750 kg/m³, floats 75% under water);
 * - buoyancy acts at the centre of the submerged volume, so a plank rights itself.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  NullEngine, Scene, Vector3, Quaternion, TransformNode, PhysicsBody, PhysicsMotionType,
  PhysicsShapeBox, PhysicsShapeSphere, PhysicsShapeCapsule, PhysicsShapeCylinder, MeshBuilder, Matrix,
} from '@babylonjs/core';
import type { PhysicsShape } from '@babylonjs/core';
import { Density } from '@rapierphysicsplugin/shared';
import { RapierPlugin } from '../plugin.js';
import type { RapierPluginOptions } from '../plugin.js';

const G = 9.81;
let engine: NullEngine;
let scene: Scene;
let plugin: RapierPlugin;

beforeAll(async () => {
  await RAPIER.init();
  engine = new NullEngine();
});
afterAll(() => engine.dispose());

function fresh(options?: RapierPluginOptions) {
  scene = new Scene(engine);
  const gravity = new Vector3(0, -G, 0);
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

function body(name: string, shape: PhysicsShape, position: Vector3, type = PhysicsMotionType.DYNAMIC, rotation?: Quaternion): PhysicsBody {
  const node = new TransformNode(name, scene);
  node.position.copyFrom(position);
  if (rotation) node.rotationQuaternion = rotation;
  const b = new PhysicsBody(node, type, false, scene);
  b.shape = shape;
  return b;
}

const cube = (size: number, density: number) => {
  const s = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(size, size, size), scene);
  s.density = density;
  return s;
};
const ball = (radius: number, density: number) => {
  const s = new PhysicsShapeSphere(Vector3.Zero(), radius, scene);
  s.density = density;
  return s;
};

/** A water region: a trigger box whose top is at y = 0. */
function pool(settings: Parameters<RapierPlugin['setFluidRegion']>[1] = { density: Density.WATER }, depth = 20): PhysicsBody {
  const shape = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(200, depth, 200), scene);
  shape.isTrigger = true;
  const b = body('pool', shape, new Vector3(0, -depth / 2, 0), PhysicsMotionType.STATIC);
  plugin.setFluidRegion(b, settings);
  return b;
}

const terminal = (mass: number, rho: number, cd: number, area: number, buoyancy = 0) => Math.sqrt((2 * (mass * G - buoyancy)) / (rho * cd * area));

describe('forces last one step (Babylon and Havok)', () => {
  it('applyForce once gives Δv = F dt / m, then no more', () => {
    fresh();
    plugin.setGravity(Vector3.Zero());
    const b = body('b', cube(1, 1), Vector3.Zero()); // 1 kg
    b.setAngularDamping(0); // the default 0.1 would slow the spin over the second
    b.applyForce(new Vector3(60, 0, 0), b.getObjectCenterWorld());
    b.applyTorque(new Vector3(0, 6, 0));
    step(60);
    expect(b.getLinearVelocity().x).toBeCloseTo(1, 3); // Havok 1.000; was 60
    expect(b.getAngularVelocity().y).toBeCloseTo(0.1 / (1 / 6), 2); // ω = τ dt / I, I = m/6
  });
});

describe('without a medium or regions', () => {
  it('bodies fall as in a vacuum', () => {
    fresh();
    const b = body('feathers', cube(1, Density.FEATHERS), new Vector3(0, 100, 0));
    step(60);
    expect(-b.getLinearVelocity().y).toBeCloseTo(G, 1);
  });
});

describe('air drag', () => {
  it('a cube of feathers reaches its terminal speed; a steel ball barely slows', () => {
    fresh({ fluidMedium: { density: Density.AIR } });
    const feathers = body('feathers', cube(1, Density.FEATHERS), new Vector3(0, 1000, 0));
    const steel = body('steel', ball(0.05, Density.STEEL), new Vector3(10, 1000, 0));
    step(600);
    // Buoyancy in air: ρ_air V g.
    expect(-feathers.getLinearVelocity().y).toBeCloseTo(terminal(2.5, Density.AIR, 1.05, 1, Density.AIR * 1 * G), 1);
    // 10 s in vacuum: 98.1 m/s; terminal 134 m/s, so drag has only begun to tell.
    const vSteel = -steel.getLinearVelocity().y;
    expect(vSteel).toBeGreaterThan(80);
    expect(vSteel).toBeLessThan(98.1);
  });

  it('a helium balloon rises', () => {
    fresh({ fluidMedium: { density: Density.AIR } });
    const balloon = body('balloon', ball(0.5, Density.HELIUM), new Vector3(0, 0, 0));
    step(120);
    expect(balloon.getLinearVelocity().y).toBeGreaterThan(0.5);
  });

  it('wind carries a falling body towards the wind speed', () => {
    fresh();
    plugin.setFluidMedium({ density: Density.AIR, velocity: new Vector3(5, 0, 0) });
    const b = body('feathers', cube(1, Density.FEATHERS), new Vector3(0, 1000, 0));
    step(600);
    expect(b.getLinearVelocity().x).toBeCloseTo(5, 1);
  });

  it('wind that starts later moves bodies that had fallen asleep', () => {
    fresh({ fluidMedium: { density: Density.AIR } });
    const floor = body('floor', cube(20, 1000), new Vector3(0, -10, 0), PhysicsMotionType.STATIC);
    floor.shape!.material = { friction: 0 };
    const b = body('foam', cube(1, Density.FOAM), new Vector3(0, 0.5, 0));
    b.shape!.material = { friction: 0 };
    step(300); // at rest, and asleep
    plugin.setFluidMedium({ density: Density.AIR, velocity: new Vector3(10, 0, 0) });
    step(60);
    expect(b.getLinearVelocity().x).toBeGreaterThan(0.5);
  });

  it('a very light, fast body slows down without reversing', () => {
    fresh({ fluidMedium: { density: Density.AIR } });
    const b = body('fluff', ball(0.01, 0.5), new Vector3(0, 100, 0)); // 2 mg
    b.setLinearVelocity(new Vector3(50, 0, 0));
    let previous = 50;
    for (let i = 0; i < 60; i++) {
      step();
      const vx = b.getLinearVelocity().x;
      expect(vx).toBeGreaterThanOrEqual(0);
      expect(vx).toBeLessThanOrEqual(previous);
      previous = vx;
    }
  });

  it('setFluidDrag: a lower drag coefficient falls faster; false opts out', () => {
    fresh({ fluidMedium: { density: Density.AIR } });
    const normal = body('normal', cube(1, Density.FEATHERS), new Vector3(0, 1000, 0));
    const sleek = body('sleek', cube(1, Density.FEATHERS), new Vector3(5, 1000, 0));
    const vacuum = body('vacuum', cube(1, Density.FEATHERS), new Vector3(10, 1000, 0));
    plugin.setFluidDrag(sleek, { dragCoefficient: 0.105 });
    plugin.setFluidDrag(vacuum, false);
    step(600);
    // Terminal speed scales with 1/sqrt(C_d): ten times less drag, about three times faster.
    expect(-sleek.getLinearVelocity().y / -normal.getLinearVelocity().y).toBeCloseTo(Math.sqrt(10), 0);
    expect(-vacuum.getLinearVelocity().y).toBeCloseTo(10 * G, 0);
  });

  it('spinning bodies slow down', () => {
    fresh();
    plugin.setFluidMedium({ density: Density.WATER }); // a thick medium, for a quick test
    const b = body('spinner', cube(1, 100), new Vector3(0, 1000, 0));
    b.setAngularVelocity(new Vector3(0, 10, 0));
    step(60);
    const w = b.getAngularVelocity().y;
    expect(w).toBeGreaterThan(0);
    expect(w).toBeLessThan(9);
  });
});

describe('water regions', () => {
  it('oak floats 75% under water and settles', () => {
    fresh();
    pool();
    const oak = body('oak', cube(1, Density.OAK), new Vector3(0, 1, 0));
    step(600);
    const bottom = oak.transformNode.position.y - 0.5;
    expect(bottom).toBeCloseTo(-0.75, 2);
    expect(Math.abs(oak.getLinearVelocity().y)).toBeLessThan(0.01);
  });

  it('ice floats about 92% under water', () => {
    fresh();
    pool();
    const ice = body('ice', cube(1, Density.ICE), new Vector3(0, 0, 0));
    step(900);
    expect(ice.transformNode.position.y - 0.5).toBeCloseTo(-0.917, 2);
  });

  it('a capsule and a cylinder of oak float at the depth that balances their weight', () => {
    fresh();
    pool();
    const cap = new PhysicsShapeCapsule(new Vector3(-1, 0, 0), new Vector3(1, 0, 0), 0.5, scene);
    cap.density = 500;
    const cyl = new PhysicsShapeCylinder(new Vector3(0, -0.5, 0), new Vector3(0, 0.5, 0), 0.5, scene);
    cyl.density = Density.OAK;
    const a = body('capsule', cap, new Vector3(0, 0.5, 0));
    const b = body('cylinder', cyl, new Vector3(5, 0.5, 0));
    step(900);
    // Half the capsule's density: it floats with its axis at the surface.
    expect(a.transformNode.position.y).toBeCloseTo(0, 2);
    // Upright cylinder 1 m tall: 0.75 m under.
    expect(b.transformNode.position.y - 0.5).toBeCloseTo(-0.75, 2);
  });

  it('steel sinks at its terminal speed in water', () => {
    fresh();
    pool({ density: Density.WATER, damping: 0 }, 400); // drag alone, as in the formula
    const r = 0.05;
    const steel = body('steel', ball(r, Density.STEEL), new Vector3(0, -1, 0));
    step(300);
    const volume = (4 / 3) * Math.PI * r ** 3;
    const expected = terminal(Density.STEEL * volume, Density.WATER, 0.47, Math.PI * r * r, Density.WATER * volume * G);
    expect(-steel.getLinearVelocity().y).toBeCloseTo(expected, 1);
  });

  it('a plank dropped in tilted rights itself', () => {
    fresh();
    pool();
    const plank = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(2, 0.4, 1), scene);
    plank.density = Density.OAK;
    const b = body('plank', plank, new Vector3(0, 1, 0), PhysicsMotionType.DYNAMIC, Quaternion.FromEulerAngles(0, 0, (80 * Math.PI) / 180));
    step(900);
    const up = Vector3.Up().applyRotationQuaternion(b.transformNode.rotationQuaternion!);
    expect((Math.acos(Math.abs(up.y)) * 180) / Math.PI).toBeLessThan(3);
  });

  it('a current carries floating bodies', () => {
    fresh();
    pool({ density: Density.WATER, velocity: new Vector3(0, 0, 2) });
    const b = body('raft', cube(1, Density.PINE), new Vector3(0, 0, 0));
    step(600);
    expect(b.getLinearVelocity().z).toBeCloseTo(2, 1);
  });

  it('a moving region carries its water with it', () => {
    fresh();
    const shape = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(200, 20, 200), scene);
    shape.isTrigger = true;
    const tank = body('tank', shape, new Vector3(0, -10, 0), PhysicsMotionType.ANIMATED);
    plugin.setFluidRegion(tank, { density: Density.WATER });
    const raft = body('raft', cube(1, Density.PINE), new Vector3(0, 0, 0));
    for (let i = 1; i <= 600; i++) {
      tank.setTargetTransform(new Vector3((i / 60) * 1.5, -10, 0), Quaternion.Identity());
      step();
    }
    expect(raft.getLinearVelocity().x).toBeCloseTo(1.5, 1);
  });

  it('only the region\'s volume counts: a body outside it falls in a vacuum', () => {
    fresh();
    pool();
    const b = body('far', cube(1, Density.OAK), new Vector3(500, 10, 0));
    step(60);
    expect(-b.getLinearVelocity().y).toBeCloseTo(G, 1);
  });

  it('thin instances float too', () => {
    fresh();
    pool();
    const mesh = MeshBuilder.CreateBox('crates', { size: 1 }, scene);
    mesh.thinInstanceSetBuffer('matrix', new Float32Array([
      ...Matrix.Translation(-3, 1, 0).asArray(), ...Matrix.Translation(3, 1, 0).asArray(),
    ]), 16);
    const b = new PhysicsBody(mesh, PhysicsMotionType.DYNAMIC, false, scene);
    b.shape = cube(1, Density.OAK);
    step(600);
    for (const i of [0, 1]) expect(Math.abs(b.getLinearVelocity(i).y)).toBeLessThan(0.01);
    const m = mesh.thinInstanceGetWorldMatrices();
    expect(m[1].getTranslation().y - 0.5).toBeCloseTo(-0.75, 2);
  });

  it('still reports trigger events for the region', () => {
    fresh();
    const region = pool();
    const events: string[] = [];
    plugin.onTriggerCollisionObservable.add((e) => events.push(e.type));
    region.setCollisionCallbackEnabled(true);
    body('oak', cube(1, Density.OAK), new Vector3(0, 2, 0));
    step(120);
    expect(events).toContain('TRIGGER_ENTERED');
  });

  it('warns when a region is not a trigger', () => {
    fresh();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const solid = body('solid', cube(1, 1000), Vector3.Zero(), PhysicsMotionType.STATIC);
    plugin.setFluidRegion(solid, { density: Density.WATER });
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
