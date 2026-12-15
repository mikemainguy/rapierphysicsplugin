/**
 * Every Babylon constraint type on real Rapier through Babylon's API,
 * checked against what Babylon's Havok plugin does with the same rig
 * (numbers measured with real Havok in Node; see joints.ts for the mapping).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  NullEngine, Scene, Vector3, Quaternion, TransformNode, PhysicsBody, PhysicsMotionType, PhysicsShapeBox,
  BallAndSocketConstraint, DistanceConstraint, HingeConstraint, SliderConstraint, LockConstraint,
  PrismaticConstraint, SpringConstraint, Physics6DoFConstraint,
  PhysicsConstraintAxis as AX, PhysicsConstraintMotorType as MT, PhysicsConstraintAxisLimitMode as LM,
} from '@babylonjs/core';
import type { PhysicsConstraint } from '@babylonjs/core';
import { RapierPlugin } from '../plugin.js';

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
let engine: NullEngine;
let scene: Scene;
let plugin: RapierPlugin;

beforeAll(async () => {
  await RAPIER.init();
  engine = new NullEngine();
});
afterAll(() => engine.dispose());
afterEach(() => scene?.dispose());

function fresh(gravity = -9.81) {
  scene = new Scene(engine);
  plugin = new RapierPlugin(RAPIER, V(0, gravity, 0));
  scene.enablePhysics(V(0, gravity, 0), plugin as never);
}

const step = (seconds: number) => {
  for (let i = 0; i < Math.round(seconds * 60); i++) (scene.getPhysicsEngine() as unknown as { _step(dt: number): void })._step(1 / 60);
};

function box(name: string, pos: Vector3, dynamic = true, size = V(1, 1, 1), mass = 1): PhysicsBody {
  const node = new TransformNode(name, scene);
  node.position.copyFrom(pos);
  node.rotationQuaternion = Quaternion.Identity();
  const b = new PhysicsBody(node, dynamic ? PhysicsMotionType.DYNAMIC : PhysicsMotionType.STATIC, false, scene);
  b.shape = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), size, scene);
  if (dynamic) b.setMassProperties({ mass });
  return b;
}

const pos = (b: PhysicsBody) => b.transformNode.position;
const euler = (b: PhysicsBody) => b.transformNode.rotationQuaternion!.toEulerAngles();
const join = (a: PhysicsBody, b: PhysicsBody, c: PhysicsConstraint) => { a.addConstraint(b, c); return c; };
/** A cube 1 m, 1 kg (I = 1/6) on a vertical hinge through its centre, no gravity. */
function hingedCube() {
  fresh(0);
  const a = box('a', V(0, 0, 0), false);
  const b = box('b', V(0, 0, 0));
  const c = join(a, b, new HingeConstraint(V(0, 0, 0), V(0, 0, 0), V(0, 1, 0), V(0, 1, 0), scene));
  return { b, c };
}
const spin = (b: PhysicsBody) => b.getAngularVelocity().y;

describe('constraint types (Havok numbers in comments)', () => {
  it('ball-and-socket: a level pendulum swings at a fixed 2 m (Havok t0.5: 1.668, 3.896)', () => {
    fresh();
    const a = box('a', V(0, 5, 0), false);
    const b = box('b', V(2, 5, 0));
    join(a, b, new BallAndSocketConstraint(V(0, 0, 0), V(-2, 0, 0), V(0, 1, 0), V(0, 1, 0), scene));
    step(0.5);
    expect(pos(b).x).toBeCloseTo(1.668, 1);
    expect(pos(b).y).toBeCloseTo(3.896, 1);
    expect(Vector3.Distance(pos(b), V(0, 5, 0))).toBeCloseTo(2, 2);
  });

  it('distance is a rod: a body starting too close is pushed out to 2 m and held there when thrown', () => {
    fresh();
    const a = box('a', V(0, 5, 0), false, V(0.2, 0.2, 0.2));
    const b = box('b', V(0, 4, 0), true, V(0.2, 0.2, 0.2));
    join(a, b, new DistanceConstraint(2, scene));
    step(0.27);
    expect(Vector3.Distance(pos(b), V(0, 5, 0))).toBeCloseTo(2, 2); // Havok 2.000 (a rope stays at ~1.35)
    b.setLinearVelocity(V(0, 8, 0));
    step(0.25);
    expect(Vector3.Distance(pos(b), V(0, 5, 0))).toBeCloseTo(2, 1); // Havok 2.000 (a rope lets it fly in to ~0.3)
  });

  it('hinge: swings in its plane; a push out of the plane is stopped (Havok t0.5: 1.667, 3.895, 0)', () => {
    fresh();
    const a = box('a', V(0, 5, 0), false);
    const b = box('b', V(2, 5, 0));
    join(a, b, new HingeConstraint(V(0, 0, 0), V(-2, 0, 0), V(0, 0, 1), V(0, 0, 1), scene));
    b.setLinearVelocity(V(0, 0, 3));
    step(0.5);
    expect(pos(b).x).toBeCloseTo(1.667, 1);
    expect(pos(b).y).toBeCloseTo(3.895, 1);
    expect(Math.abs(pos(b).z)).toBeLessThan(0.01);
  });

  it('slider slides and turns about its axis; prismatic only slides (Havok: spin 4.5 vs 0)', () => {
    fresh();
    const rig = (z: number, C: typeof SliderConstraint) => {
      const a = box('a' + z, V(0, 5, z), false, V(0.2, 0.2, 0.2));
      const b = box('b' + z, V(1, 5, z));
      join(a, b, new C(V(0, 0, 0), V(-1, 0, 0), V(1, 0, 0), V(1, 0, 0), scene));
      b.setLinearVelocity(V(1, 0, 0));
      b.setAngularVelocity(V(5, 0, 0));
      return b;
    };
    const slider = rig(0, SliderConstraint);
    const prismatic = rig(5, PrismaticConstraint);
    step(1);
    expect(pos(slider).x).toBeCloseTo(2, 1);
    expect(pos(prismatic).x).toBeCloseTo(2, 1);
    expect(pos(slider).y).toBeCloseTo(5, 1);
    expect(slider.getAngularVelocity().x).toBeGreaterThan(4);
    expect(Math.abs(prismatic.getAngularVelocity().x)).toBeLessThan(0.01);
  });

  it('lock: a cantilever stays level', () => {
    fresh();
    const a = box('a', V(0, 5, 0), false);
    const b = box('b', V(1.2, 5, 0), true, V(1.4, 0.3, 0.3));
    join(a, b, new LockConstraint(V(0.5, 0, 0), V(-0.7, 0, 0), V(0, 1, 0), V(0, 1, 0), scene));
    step(1);
    expect(pos(b).y).toBeCloseTo(5, 2);
    expect(Math.abs(euler(b).z)).toBeLessThan(0.01);
  });

  it('six-DOF: (0,0) locks an axis, other limits limit, unlisted axes are free (Havok: falls 1 m, spins freely)', () => {
    fresh();
    const a = box('a', V(0, 5, 0), false, V(0.2, 0.2, 0.2));
    const b = box('b', V(0, 5, 0), true, V(0.5, 0.5, 0.5));
    // Frame X along world y: LINEAR_X is vertical.
    join(a, b, new Physics6DoFConstraint({ pivotA: V(0, 0, 0), pivotB: V(0, 0, 0), axisA: V(0, 1, 0), axisB: V(0, 1, 0) },
      [{ axis: AX.LINEAR_X, minLimit: -1, maxLimit: 0 }], scene));
    b.setLinearVelocity(V(1, 0, 0));
    b.setAngularVelocity(V(0, 2, 0));
    step(1);
    expect(pos(b).y).toBeCloseTo(4, 2); // Havok 4.000 (old mapping: fell 5 m or locked)
    expect(pos(b).x).toBeCloseTo(1, 1); // Havok 1.000: unlisted linear axes free
    expect(b.getAngularVelocity().y).toBeGreaterThan(1.5); // Havok 1.81: unlisted angular axes free
  });

  it('six-DOF: an angular limit stops the turn at the limit (Havok yaw 0.500)', () => {
    fresh();
    const a = box('a', V(0, 5, 0), false, V(0.2, 0.2, 0.2));
    const b = box('b', V(0, 5, 0), true, V(2, 0.2, 0.2));
    join(a, b, new Physics6DoFConstraint({ pivotA: V(0, 0, 0), pivotB: V(0, 0, 0), axisA: V(1, 0, 0), axisB: V(1, 0, 0) }, [
      { axis: AX.LINEAR_X, minLimit: 0, maxLimit: 0 }, { axis: AX.LINEAR_Y, minLimit: 0, maxLimit: 0 }, { axis: AX.LINEAR_Z, minLimit: 0, maxLimit: 0 },
      { axis: AX.ANGULAR_X, minLimit: 0, maxLimit: 0 }, { axis: AX.ANGULAR_Y, minLimit: -0.5, maxLimit: 0.5 }, { axis: AX.ANGULAR_Z, minLimit: 0, maxLimit: 0 },
    ], scene));
    b.setAngularVelocity(V(0, 3, 0));
    step(1);
    expect(Math.abs(euler(b).y)).toBeCloseTo(0.5, 2);
    expect(pos(b).y).toBeCloseTo(5, 2);
  });

  it('spring: free between min and max, a spring beyond (Havok hanging: 5.30 at 1 s, 5.94 at 4 s, 6.67 at 16 s)', () => {
    fresh();
    const a = box('a', V(0, 10, 0), false);
    const b = box('b', V(0, 7, 0));
    join(a, b, new SpringConstraint(V(0, 0, 0), V(0, 0, 0), V(0, 1, 0), V(0, 1, 0), 1, 5, 5, 2, scene));
    step(0.5);
    expect(10 - pos(b).y).toBeCloseTo(4.235, 1); // free fall inside the range, same as Havok
    step(0.5);
    expect(10 - pos(b).y).toBeGreaterThan(5.30 * 0.97);
    expect(10 - pos(b).y).toBeLessThan(5.30 * 1.05);
    step(3);
    expect(10 - pos(b).y).toBeGreaterThan(5.94 * 0.97);
    expect(10 - pos(b).y).toBeLessThan(5.94 * 1.05);
    step(12);
    expect(10 - pos(b).y).toBeGreaterThan(6.67 * 0.97);
    expect(10 - pos(b).y).toBeLessThan(6.67 * 1.05); // the old mapping (rest length 0) hung at 2.0
  });

  it('bodies joined by a constraint do not collide unless collision: true', () => {
    // Overlapping boxes on a ball-and-socket: without contacts the box hangs from the pivot (Havok x 0.005);
    // with contacts it is shoved sideways.
    fresh();
    const a = box('a', V(0, 5, 0), false);
    const b = box('b', V(0.5, 5, 0));
    const c = join(a, b, new BallAndSocketConstraint(V(0.25, 0, 0), V(-0.25, 0, 0), V(0, 1, 0), V(0, 1, 0), scene));
    expect(plugin.getCollisionsEnabled(c)).toBe(false);
    step(1);
    expect(Math.abs(pos(b).x)).toBeLessThan(0.05);

    fresh();
    const a2 = box('a', V(0, 5, 0), false);
    const b2 = box('b', V(0.5, 5, 0));
    const c2 = new BallAndSocketConstraint(V(0.25, 0, 0), V(-0.25, 0, 0), V(0, 1, 0), V(0, 1, 0), scene);
    (c2 as unknown as { _options: { collision: boolean } })._options.collision = true;
    join(a2, b2, c2);
    expect(plugin.getCollisionsEnabled(c2)).toBe(true);
    step(1);
    expect(Math.abs(pos(b2).x)).toBeGreaterThan(0.1);
  });
});

describe('limits, motors and friction (Havok semantics)', () => {
  it('prismatic limits set after creation hold the body (Havok y 4.000)', () => {
    fresh();
    const a = box('a', V(0, 5, 0), false, V(0.2, 0.2, 0.2));
    const b = box('b', V(0, 5, 0), true, V(0.5, 0.5, 0.5));
    const c = join(a, b, new PrismaticConstraint(V(0, 0, 0), V(0, 0, 0), V(0, 1, 0), V(0, 1, 0), scene));
    plugin.setAxisMode(c, AX.LINEAR_X, LM.LIMITED);
    plugin.setAxisMinLimit(c, AX.LINEAR_X, -1);
    plugin.setAxisMaxLimit(c, AX.LINEAR_X, 0);
    step(1);
    expect(pos(b).y).toBeCloseTo(4, 2);
  });

  it('a motor with no max force set does nothing (as in Havok)', () => {
    const { b, c } = hingedCube();
    plugin.setAxisMotorType(c, AX.ANGULAR_X, MT.VELOCITY);
    plugin.setAxisMotorTarget(c, AX.ANGULAR_X, 3);
    step(0.5);
    expect(Math.abs(spin(b))).toBeLessThan(1e-3);
  });

  it('a velocity motor pushes with at most its max force (Havok: +0.0998 rad/s per step for 1 N·m on I = 1/6)', () => {
    const { b, c } = hingedCube();
    plugin.setAxisMotorType(c, AX.ANGULAR_X, MT.VELOCITY);
    plugin.setAxisMotorTarget(c, AX.ANGULAR_X, 3);
    plugin.setAxisMotorMaxForce(c, AX.ANGULAR_X, 1);
    step(4 / 60);
    expect(Math.abs(spin(b))).toBeCloseTo(0.3983, 2); // Havok after 4 steps
    plugin.setAxisMotorMaxForce(c, AX.ANGULAR_X, 1000);
    step(2 / 60);
    expect(Math.abs(spin(b))).toBeCloseTo(3, 1); // strong motor: at target within a step or two
  });

  it('prismatic velocity and position motors reach their targets (Havok: x 1.000 at 1 m/s; then -0.500)', () => {
    fresh();
    const a = box('a', V(0, 5, 0), false, V(0.2, 0.2, 0.2));
    const b = box('b', V(0, 5, 0), true, V(0.5, 0.5, 0.5));
    const c = join(a, b, new PrismaticConstraint(V(0, 0, 0), V(0, 0, 0), V(1, 0, 0), V(1, 0, 0), scene));
    plugin.setAxisMotorType(c, AX.LINEAR_X, MT.VELOCITY);
    plugin.setAxisMotorTarget(c, AX.LINEAR_X, 1);
    plugin.setAxisMotorMaxForce(c, AX.LINEAR_X, 100);
    step(1);
    expect(pos(b).x).toBeCloseTo(1, 1);
    expect(b.getLinearVelocity().x).toBeCloseTo(1, 2);
    plugin.setAxisMotorType(c, AX.LINEAR_X, MT.POSITION);
    plugin.setAxisMotorTarget(c, AX.LINEAR_X, -0.5);
    step(2);
    expect(pos(b).x).toBeCloseTo(-0.5, 2); // the old mapping stalled at 0.35
  });

  it('axis friction brakes with about that torque (Havok: 3 → 2.8952 rad/s in one step for friction 1 on I = 1/6)', () => {
    const { b, c } = hingedCube();
    plugin.setAxisFriction(c, AX.ANGULAR_X, 1);
    b.setAngularVelocity(V(0, 3, 0));
    step(1 / 60);
    const drop = 3 - Math.abs(spin(b));
    expect(drop).toBeGreaterThan(0.09);
    expect(drop).toBeLessThan(0.12);
    step(1);
    expect(Math.abs(spin(b))).toBeLessThan(1e-3); // stopped
  });

  it('switching a motor off hands the axis back to its friction (Havok keeps spinning; documented difference)', () => {
    const { b, c } = hingedCube();
    plugin.setAxisFriction(c, AX.ANGULAR_X, 1);
    plugin.setAxisMotorType(c, AX.ANGULAR_X, MT.VELOCITY);
    plugin.setAxisMotorTarget(c, AX.ANGULAR_X, 3);
    plugin.setAxisMotorMaxForce(c, AX.ANGULAR_X, 1000);
    step(0.5);
    expect(Math.abs(spin(b))).toBeCloseTo(3, 1);
    plugin.setAxisMotorType(c, AX.ANGULAR_X, MT.NONE);
    step(1);
    expect(Math.abs(spin(b))).toBeLessThan(1e-3);
  });

  it('a position motor turns a hinge to its target (Havok does nothing here; documented difference)', () => {
    const { b, c } = hingedCube();
    plugin.setAxisMotorType(c, AX.ANGULAR_X, MT.POSITION);
    plugin.setAxisMotorTarget(c, AX.ANGULAR_X, 1);
    plugin.setAxisMotorMaxForce(c, AX.ANGULAR_X, 100);
    step(2);
    expect(Math.abs(euler(b).y)).toBeCloseTo(1, 2);
  });

  it('settings made before the joint exists are applied when it is added', () => {
    fresh(0);
    const a = box('a', V(0, 0, 0), false);
    const b = box('b', V(0, 0, 0));
    const c = new HingeConstraint(V(0, 0, 0), V(0, 0, 0), V(0, 1, 0), V(0, 1, 0), scene);
    // Babylon calls these through the plugin; set them before addConstraint.
    plugin.setAxisMotorType(c, AX.ANGULAR_X, MT.VELOCITY);
    plugin.setAxisMotorTarget(c, AX.ANGULAR_X, 2);
    plugin.setAxisMotorMaxForce(c, AX.ANGULAR_X, 1000);
    join(a, b, c);
    step(0.25);
    expect(Math.abs(spin(b))).toBeCloseTo(2, 1);
    expect(plugin.getAxisMotorTarget(c, AX.ANGULAR_X)).toBe(2);
  });

  it('locking a hinge axis at runtime (rebuilds the joint) stops it turning; settings survive', () => {
    const { b, c } = hingedCube();
    plugin.setAxisFriction(c, AX.ANGULAR_X, 0.5);
    b.setAngularVelocity(V(0, 3, 0));
    plugin.setAxisMode(c, AX.ANGULAR_X, LM.LOCKED);
    step(0.25);
    expect(Math.abs(spin(b))).toBeLessThan(0.05);
    expect(plugin.getAxisFriction(c, AX.ANGULAR_X)).toBe(0.5);
  });
});

/**
 * Soft limits on a six-DOF joint: free inside [min, max], a spring outside
 * it. The rig: a 1 kg, 1 m cube (I = 1/6) on a fixed pivot at its centre, no
 * gravity, every other axis locked, set moving along the soft axis. Havok's
 * numbers (in the comments) were measured on @babylonjs/havok 1.3.11 with the
 * same rig in Node.
 */
describe('soft limits (Havok numbers in comments)', () => {
  type Soft = { axis: number; min: number; max: number; stiffness: number; damping: number };
  /** Runs the rig for `ticks` and samples its coordinate on the soft axis every tick. */
  function softRig(soft: Soft, speed: number, ticks = 240) {
    fresh(0);
    const a = box('a', V(0, 0, 0), false);
    const b = box('b', V(0, 0, 0));
    const limits = [AX.LINEAR_X, AX.LINEAR_Y, AX.LINEAR_Z, AX.ANGULAR_X, AX.ANGULAR_Y, AX.ANGULAR_Z].map((axis) =>
      axis === soft.axis
        ? { axis, minLimit: soft.min, maxLimit: soft.max, stiffness: soft.stiffness, damping: soft.damping }
        : { axis, minLimit: 0, maxLimit: 0 });
    join(a, b, new Physics6DoFConstraint({ pivotA: V(0, 0, 0), pivotB: V(0, 0, 0), axisA: V(1, 0, 0), axisB: V(1, 0, 0), perpAxisA: V(0, 1, 0), perpAxisB: V(0, 1, 0) }, limits, scene));
    if (soft.axis === AX.LINEAR_X) b.setLinearVelocity(V(speed, 0, 0));
    else b.setAngularVelocity(V(0, 0, speed));
    const at: number[] = [];
    for (let i = 0; i < ticks; i++) {
      step(1 / 60);
      at.push(soft.axis === AX.LINEAR_X ? pos(b).x : euler(b).z);
    }
    const peak = (from: number, to: number) => Math.max(...at.slice(from, to).map(Math.abs));
    const firstZero = at.findIndex((v, i) => i > 2 && Math.sign(v) !== Math.sign(at[i - 1]!)) + 1;
    return { at, peak, firstZero };
  }
  const near = (value: number, havok: number, within = 0.05) => {
    expect(value).toBeGreaterThan(havok * (1 - within));
    expect(value).toBeLessThan(havok * (1 + within));
  };

  it('an angular soft limit is a spring outside its range, stiffness in N·m/rad (Havok peak 0.265, zero at tick 25)', () => {
    const run = softRig({ axis: AX.ANGULAR_Z, min: -0.01, max: 0.01, stiffness: 10, damping: 0 }, 2);
    near(run.peak(0, 30), 0.265); // 0.01 + 2 / √(10 / (1/6)): a spring of 10 N·m/rad
    expect(run.firstZero).toBeGreaterThanOrEqual(24);
    expect(run.firstZero).toBeLessThanOrEqual(27);
    near(softRig({ axis: AX.ANGULAR_Z, min: -0.01, max: 0.01, stiffness: 40, damping: 0 }, 2).peak(0, 15), 0.138); // stiffer, Havok 0.138
  });

  it('is free inside its range (Havok: 0.199 at 0.1 s, peak 0.552 for ±0.3)', () => {
    const run = softRig({ axis: AX.ANGULAR_Z, min: -0.3, max: 0.3, stiffness: 10, damping: 0 }, 2);
    expect(run.at[5]).toBeCloseTo(0.2, 2); // turning at its own speed, 2 rad/s, untouched
    near(run.peak(0, 60), 0.552);
  });

  it('damps in N·m·s/rad (Havok, damping 0.2: first peak 0.237, the fourth 0.111)', () => {
    const run = softRig({ axis: AX.ANGULAR_Z, min: -0.01, max: 0.01, stiffness: 10, damping: 0.2 }, 2);
    near(run.peak(0, 30), 0.237);
    near(run.peak(75, 95), 0.111, 0.15);
  });

  it('a linear soft limit is a spring in N/m (Havok peak 0.326, and 0.261 with damping 1 N·s/m)', () => {
    near(softRig({ axis: AX.LINEAR_X, min: -0.01, max: 0.01, stiffness: 10, damping: 0 }, 1).peak(0, 60), 0.326);
    near(softRig({ axis: AX.LINEAR_X, min: -0.01, max: 0.01, stiffness: 10, damping: 1 }, 1).peak(0, 60), 0.261);
  });

  it('locks a limit of 0 to 0 even with a stiffness, as Havok does', () => {
    const run = softRig({ axis: AX.ANGULAR_Z, min: 0, max: 0, stiffness: 10, damping: 0 }, 2, 30);
    expect(run.peak(0, 30)).toBeLessThan(0.01); // Havok 0.000
  });
});

describe('enable, disable and dispose', () => {
  it('a disabled constraint lets go; enabling it again rebuilds it', () => {
    fresh();
    const a = box('a', V(0, 5, 0), false);
    const b = box('b', V(2, 5, 0));
    const c = join(a, b, new BallAndSocketConstraint(V(0, 0, 0), V(-2, 0, 0), V(0, 1, 0), V(0, 1, 0), scene));
    plugin.setEnabled(c, false);
    expect(plugin.getEnabled(c)).toBe(false);
    step(0.5);
    expect(pos(b).x).toBeCloseTo(2, 2); // falls straight down
    expect(pos(b).y).toBeLessThan(4);
    plugin.setEnabled(c, true);
    expect(plugin.getEnabled(c)).toBe(true);
    step(0.5);
    expect(Vector3.Distance(pos(b), V(0, 5, 0))).toBeCloseTo(2, 1); // pulled back onto the pivot sphere
  });

  it('disposing a constraint removes the joint', () => {
    fresh();
    const a = box('a', V(0, 5, 0), false);
    const b = box('b', V(2, 5, 0));
    const c = join(a, b, new BallAndSocketConstraint(V(0, 0, 0), V(-2, 0, 0), V(0, 1, 0), V(0, 1, 0), scene));
    c.dispose();
    step(0.5);
    expect(pos(b).x).toBeCloseTo(2, 2);
    expect(pos(b).y).toBeLessThan(4);
  });
});
