/**
 * Friction and restitution on real Rapier through Babylon's API, compared with
 * Havok (@babylonjs/havok 1.3.11, measured in Node with the same scenes):
 * - A 0.8 ball dropped on a ground without a material bounces with e = 0.777 on
 *   Havok (restitution combines by maximum; Havok loses ~3% per bounce).
 * - A box of friction 1.0 slides on a 0.2 ground with μ = 0.200 (minimum).
 * - Explicit modes: MULTIPLY 0.8 × 0.5 → e 0.388; AVERAGE 0.8/0.2 → 0.485;
 *   friction MAXIMUM 1.0/0.2 → μ 1.045; AVERAGE → 0.602.
 * Rapier loses no energy at a bounce, so e is compared with the combined value.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  NullEngine, Scene, Vector3, Quaternion, TransformNode, PhysicsBody, PhysicsMotionType,
  PhysicsShapeBox, PhysicsShapeSphere, PhysicsMaterialCombineMode as Mode,
} from '@babylonjs/core';
import type { PhysicsShape, PhysicsMaterial } from '@babylonjs/core';
import { Restitution, Friction, CombineMode } from '@rapierphysicsplugin/shared';
import { RapierPlugin } from '../plugin.js';
import type { RapierPluginOptions } from '../plugin.js';

let engine: NullEngine;
let scene: Scene;

beforeAll(async () => {
  await RAPIER.init();
  engine = new NullEngine();
});
afterAll(() => engine.dispose());

function fresh(options?: RapierPluginOptions) {
  scene = new Scene(engine);
  const gravity = new Vector3(0, -9.81, 0);
  scene.enablePhysics(gravity, new RapierPlugin(RAPIER, gravity, options) as never);
}
afterEach(() => {
  scene?.dispose();
  vi.restoreAllMocks();
});

const step = () => (scene.getPhysicsEngine() as unknown as { _step(dt: number): void })._step(1 / 60);

function body(name: string, shape: PhysicsShape, position: Vector3, type = PhysicsMotionType.DYNAMIC): PhysicsBody {
  const node = new TransformNode(name, scene);
  node.position.copyFrom(position);
  const b = new PhysicsBody(node, type, false, scene);
  b.shape = shape;
  return b;
}

function ground(material?: PhysicsMaterial, length = 20): PhysicsBody {
  const shape = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(length, 1, 20), scene);
  if (material) shape.material = material;
  return body('ground', shape, new Vector3(0, -0.5, 0), PhysicsMotionType.STATIC); // top at y = 0
}

/** Rebound speed / impact speed of a ball dropped 2 m onto the ground. */
function bounce(ballMaterial?: PhysicsMaterial, groundMaterial?: PhysicsMaterial, materialAfterBody = false): number {
  ground(groundMaterial);
  const shape = new PhysicsShapeSphere(Vector3.Zero(), 0.5, scene);
  if (ballMaterial && !materialAfterBody) shape.material = ballMaterial;
  const ball = body('ball', shape, new Vector3(0, 2.5, 0));
  if (ballMaterial && materialAfterBody) shape.material = ballMaterial;
  let vin = 0;
  let vout = 0;
  for (let i = 0; i < 120; i++) {
    const before = ball.getLinearVelocity().y;
    step();
    const v = ball.getLinearVelocity().y;
    if (vin === 0 && v > before + 1e-3) vin = -before;
    if (vin !== 0) vout = Math.max(vout, v);
  }
  return vout / vin;
}

/** Deceleration / g of a box sliding at 5 m/s: the friction in effect. */
function slide(boxMaterial?: PhysicsMaterial, groundMaterial?: PhysicsMaterial): number {
  ground(groundMaterial, 200);
  const shape = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(1, 1, 1), scene);
  if (boxMaterial) shape.material = boxMaterial;
  const box = body('box', shape, new Vector3(-50, 0.5, 0));
  for (let i = 0; i < 10; i++) step();
  box.setLinearVelocity(new Vector3(5, 0, 0));
  step();
  const v0 = box.getLinearVelocity().x;
  for (let i = 0; i < 15; i++) step();
  return (v0 - box.getLinearVelocity().x) / (15 / 60) / 9.81;
}

describe('default combine modes (Babylon: restitution maximum, friction minimum)', () => {
  it('a bouncy ball keeps its bounce on a ground without a material', () => {
    fresh();
    expect(bounce({ restitution: 0.8 })).toBeCloseTo(0.8, 2); // Havok 0.777; was 0.400 (average)
  });

  it('the bouncier of two materials decides the bounce', () => {
    fresh();
    expect(bounce({ restitution: 0.8 }, { restitution: 0.5 })).toBeCloseTo(0.8, 2); // was 0.650
  });

  it('the more slippery of two materials decides the friction', () => {
    fresh();
    expect(slide({ friction: 1.0 }, { friction: 0.2 })).toBeCloseTo(0.2, 2); // Havok 0.200; was 0.601
  });

  it('materials set after the body exists get the same rules', () => {
    fresh();
    expect(bounce({ restitution: 0.8 }, undefined, true)).toBeCloseTo(0.8, 2);
  });
});

describe('explicit combine modes', () => {
  it('multiply, when both ask for it', () => {
    fresh();
    expect(bounce({ restitution: 0.8, restitutionCombine: Mode.MULTIPLY }, { restitution: 0.5, restitutionCombine: Mode.MULTIPLY }))
      .toBeCloseTo(0.4, 2);
  });

  it('average, when both ask for it', () => {
    fresh();
    expect(bounce({ restitution: 0.8, restitutionCombine: Mode.ARITHMETIC_MEAN }, { restitution: 0.2, restitutionCombine: Mode.ARITHMETIC_MEAN }))
      .toBeCloseTo(0.5, 2); // Havok 0.485
  });

  it('multiply wins over minimum, as in Babylon', () => {
    fresh();
    expect(bounce({ restitution: 0.8, restitutionCombine: Mode.MULTIPLY }, { restitution: 0.5, restitutionCombine: Mode.MINIMUM }))
      .toBeCloseTo(0.4, 2);
  });

  it('multiply against the default maximum: Rapier uses maximum (Babylon/Havok: multiply, e 0.388)', () => {
    fresh({ materialWarnings: false });
    expect(bounce({ restitution: 0.8, restitutionCombine: Mode.MULTIPLY }, { restitution: 0.5 })).toBeCloseTo(0.8, 2);
  });

  it('friction maximum wins over the default minimum', () => {
    fresh();
    const mu = slide({ friction: 1.0, frictionCombine: Mode.MAXIMUM }, { friction: 0.2 }); // Havok 1.045
    expect(mu).toBeGreaterThan(0.95);
    expect(mu).toBeLessThan(1.1);
  });

  it('thin instances copy the template collider\'s rules', async () => {
    fresh();
    ground();
    const { MeshBuilder, Matrix } = await import('@babylonjs/core');
    const mesh = MeshBuilder.CreateSphere('balls', { diameter: 1 }, scene);
    mesh.thinInstanceSetBuffer('matrix', new Float32Array([
      ...Matrix.Translation(-3, 2.5, 0).asArray(), ...Matrix.Translation(3, 2.5, 0).asArray(),
    ]), 16);
    const shape = new PhysicsShapeSphere(Vector3.Zero(), 0.5, scene);
    shape.material = { restitution: 0.8 };
    const b = new PhysicsBody(mesh, PhysicsMotionType.DYNAMIC, false, scene);
    b.shape = shape;
    let vin = 0;
    let vout = 0;
    for (let i = 0; i < 120; i++) {
      const before = b.getLinearVelocity(1).y;
      step();
      const v = b.getLinearVelocity(1).y;
      if (vin === 0 && v > before + 1e-3) vin = -before;
      if (vin !== 0) vout = Math.max(vout, v);
    }
    expect(vout / vin).toBeCloseTo(0.8, 2);
  });
});

describe('warnings', () => {
  it('warns once when touching bodies use modes Rapier combines differently', () => {
    fresh();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Babylon: average beats maximum. Rapier: maximum beats average.
    bounce({ restitution: 0.8, restitutionCombine: Mode.ARITHMETIC_MEAN }, { restitution: 0.2 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/"ball".*"ground"|"ground".*"ball"/);
    expect(String(warn.mock.calls[0][0])).toMatch(/restitution.*arithmetic mean.*maximum/);
  });

  it('stays quiet for default or matching modes, and when turned off', () => {
    fresh();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    bounce({ restitution: 0.8, restitutionCombine: Mode.MULTIPLY }, { restitution: 0.5, restitutionCombine: Mode.MINIMUM });
    scene.dispose();
    fresh();
    bounce({ restitution: 0.8 }, { restitution: 0.5 });
    scene.dispose();
    fresh({ materialWarnings: false });
    bounce({ restitution: 0.8, restitutionCombine: Mode.ARITHMETIC_MEAN }, { restitution: 0.2 });
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns once that staticFriction is not used', () => {
    fresh();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    slide({ friction: 0.4, staticFriction: 0.9 }, { friction: 0.4, staticFriction: 0.9 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/staticFriction \(0\.9\) is not used/);
  });
});

describe('combine mode values', () => {
  it('match Babylon\'s PhysicsMaterialCombineMode', () => {
    expect(CombineMode).toEqual({
      GEOMETRIC_MEAN: Mode.GEOMETRIC_MEAN, MINIMUM: Mode.MINIMUM, MAXIMUM: Mode.MAXIMUM,
      ARITHMETIC_MEAN: Mode.ARITHMETIC_MEAN, MULTIPLY: Mode.MULTIPLY,
    });
  });
});

describe('reference tables', () => {
  it('a rubber ball on wood bounces like rubber; rubber on ice slides like ice', () => {
    fresh();
    expect(bounce({ restitution: Restitution.RUBBER }, { restitution: Restitution.WOOD })).toBeCloseTo(0.8, 2);
    scene.dispose();
    fresh();
    expect(slide({ friction: Friction.RUBBER }, { friction: Friction.ICE })).toBeCloseTo(0.03, 2);
  });
});
