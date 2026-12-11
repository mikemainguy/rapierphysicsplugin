/**
 * ANIMATED bodies with a velocity, and body damping, on real Rapier through
 * Babylon's API, checked against numbers measured on Babylon's Havok plugin.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  NullEngine, Scene, Vector3, Quaternion, TransformNode, PhysicsBody, PhysicsMotionType, PhysicsShapeBox, PhysicsShapeSphere,
} from '@babylonjs/core';
import { RapierPlugin } from '../plugin.js';

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
let engine: NullEngine;
let scene: Scene;

beforeAll(async () => {
  await RAPIER.init();
  engine = new NullEngine();
});
afterAll(() => engine.dispose());
afterEach(() => scene?.dispose());

function fresh(gravity = 0) {
  scene = new Scene(engine);
  scene.enablePhysics(V(0, gravity, 0), new RapierPlugin(RAPIER, V(0, gravity, 0)) as never);
}
const step = (n = 1) => {
  for (let i = 0; i < n; i++) (scene.getPhysicsEngine() as unknown as { _step(dt: number): void })._step(1 / 60);
};

function make(name: string, at: Vector3, type: PhysicsMotionType, shape: 'box' | 'ball' = 'box', disablePreStep?: boolean): PhysicsBody {
  const node = new TransformNode(name, scene);
  node.position.copyFrom(at);
  node.rotationQuaternion = Quaternion.Identity();
  const b = new PhysicsBody(node, type, false, scene);
  b.shape = shape === 'box'
    ? new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), V(1, 1, 1), scene)
    : new PhysicsShapeSphere(Vector3.Zero(), 0.5, scene);
  if (type === PhysicsMotionType.DYNAMIC) b.setMassProperties({ mass: 1 });
  if (disablePreStep !== undefined) b.disablePreStep = disablePreStep;
  return b;
}
const { ANIMATED, DYNAMIC, STATIC } = PhysicsMotionType;
const x = (b: PhysicsBody) => b.transformNode.position.x;
const yaw = (b: PhysicsBody) => b.transformNode.rotationQuaternion!.toEulerAngles().y;

describe('ANIMATED bodies move at their velocity (Havok numbers in comments)', () => {
  it('setLinearVelocity moves the body at that speed and it pushes a dynamic ball along', () => {
    fresh();
    const box = make('box', V(-2, 0, 0), ANIMATED);
    const ball = make('ball', V(0, 0, 0), DYNAMIC, 'ball');
    box.setLinearVelocity(V(3, 0, 0));
    expect(box.getLinearVelocity().x).toBe(3); // readable straight away, as in Havok
    step(1);
    expect(x(box)).toBeCloseTo(-1.95, 4); // Havok -1.9500
    step(19);
    expect(x(box)).toBeCloseTo(-1, 3); // Havok -1.0000
    step(40);
    expect(x(box)).toBeCloseTo(1, 3); // Havok 1.0000 (was -2: the velocity was ignored)
    expect(box.getLinearVelocity().x).toBeCloseTo(3, 4);
    expect(x(ball)).toBeGreaterThan(1.9); // Havok 2.000: carried in front of the box
    expect(ball.getLinearVelocity().x).toBeGreaterThan(2.5); // Havok 3.000
  });

  it('setAngularVelocity turns it at that rate', () => {
    fresh();
    const b = make('b', V(0, 0, 0), ANIMATED);
    b.setAngularVelocity(V(0, 2, 0));
    step(30);
    expect(yaw(b)).toBeCloseTo(1, 3); // Havok 1.0000
    expect(b.getAngularVelocity().y).toBeCloseTo(2, 4);
    b.setAngularVelocity(V(0, 0, 0));
    step(30);
    expect(yaw(b)).toBeCloseTo(1, 3);
  });

  it('gravity, damping and impulses do not affect it', () => {
    fresh(-9.81);
    const b = make('b', V(0, 5, 0), ANIMATED);
    b.setLinearDamping(2);
    b.setLinearVelocity(V(1, 0, 0));
    b.applyImpulse(V(0, 0, 5), V(0, 5, 0));
    step(60);
    expect(x(b)).toBeCloseTo(1, 3); // Havok 1.0000
    expect(b.transformNode.position.y).toBeCloseTo(5, 4);
    expect(b.transformNode.position.z).toBeCloseTo(0, 4);
  });

  it('setting the velocity to zero stops it', () => {
    fresh();
    const b = make('b', V(0, 0, 0), ANIMATED);
    b.setLinearVelocity(V(3, 0, 0));
    step(30);
    b.setLinearVelocity(V(0, 0, 0));
    step(30);
    expect(x(b)).toBeCloseTo(1.5, 3); // Havok 1.500
    expect(b.getLinearVelocity().x).toBe(0);
  });

  it('with the pre-step on (the node drives the body) the velocity still moves it', () => {
    fresh();
    const b = make('b', V(0, 0, 0), ANIMATED, 'box', false);
    b.setLinearVelocity(V(3, 0, 0));
    step(60);
    expect(x(b)).toBeCloseTo(3, 3); // Havok 3.0000
  });

  it('velocity carries over between DYNAMIC and ANIMATED; STATIC drops it', () => {
    fresh();
    const a = make('a', V(0, 0, 0), ANIMATED);
    a.setLinearVelocity(V(3, 0, 0));
    a.setAngularVelocity(V(0, 2, 0));
    step(30);
    a.setMotionType(DYNAMIC);
    a.setAngularDamping(0);
    step(30);
    expect(x(a)).toBeCloseTo(3, 2); // Havok 3.000
    expect(a.getLinearVelocity().x).toBeCloseTo(3, 3);
    expect(a.getAngularVelocity().y).toBeCloseTo(2, 3);

    const d = make('d', V(0, 0, 10), DYNAMIC);
    d.setAngularDamping(0);
    d.setLinearVelocity(V(3, 0, 0));
    d.setAngularVelocity(V(0, 2, 0));
    step(30);
    d.setMotionType(ANIMATED);
    step(30);
    expect(x(d)).toBeCloseTo(3, 2); // Havok 3.000 (was 1.5: it stopped dead)
    expect(d.getLinearVelocity().x).toBeCloseTo(3, 3);
    expect(d.getAngularVelocity().y).toBeCloseTo(2, 3);

    d.setMotionType(STATIC);
    step(30);
    d.setMotionType(ANIMATED);
    step(30);
    expect(x(d)).toBeCloseTo(3, 2); // Havok: stays put
    expect(d.getLinearVelocity().x).toBeCloseTo(0, 3);
  });

  it('setTargetTransform goes to the target and stops there (Havok keeps flying on; documented difference)', () => {
    fresh();
    const b = make('b', V(0, 0, 0), ANIMATED);
    b.setLinearVelocity(V(3, 0, 0));
    step(30);
    b.setTargetTransform(V(0, 0, 0), Quaternion.Identity());
    step(1);
    expect(x(b)).toBeCloseTo(0, 4);
    step(29);
    expect(x(b)).toBeCloseTo(0, 4);
  });

  it('a STATIC body ignores a velocity', () => {
    fresh();
    const b = make('b', V(0, 0, 0), STATIC);
    b.setLinearVelocity(V(3, 0, 0));
    step(30);
    expect(x(b)).toBe(0);
    expect(b.getLinearVelocity().x).toBe(0);
  });
});

describe('damping (Havok numbers in comments)', () => {
  it('bodies start with angular damping 0.1 and no linear damping, as in Havok', () => {
    fresh();
    const b = make('b', V(0, 0, 0), DYNAMIC);
    expect(b.getLinearDamping()).toBe(0);
    expect(b.getAngularDamping()).toBeCloseTo(0.1, 6);
    b.setLinearVelocity(V(4, 0, 0));
    b.setAngularVelocity(V(0, 4, 0));
    step(360);
    expect(b.getLinearVelocity().x).toBeCloseTo(4, 3);
    expect(b.getAngularVelocity().y).toBeCloseTo(2.19, 1); // Havok 2.19 after 6 s (was 4.00)
    expect(b.getAngularVelocity().y).toBeGreaterThan(2.15);
    expect(b.getAngularVelocity().y).toBeLessThan(2.23);
  });

  it('a body made ANIMATED and later DYNAMIC still has the default', () => {
    fresh();
    const b = make('b', V(0, 0, 0), ANIMATED);
    b.setMotionType(DYNAMIC);
    expect(b.getAngularDamping()).toBeCloseTo(0.1, 6);
  });

  it('setAngularDamping(0) spins forever; set values slow at about Havok\'s rate', () => {
    fresh();
    const free = make('free', V(0, 0, 0), DYNAMIC);
    free.setAngularDamping(0);
    free.setAngularVelocity(V(0, 4, 0));
    const damped = make('damped', V(5, 0, 0), DYNAMIC);
    damped.setLinearDamping(0.5);
    damped.setAngularDamping(0.5);
    damped.setLinearVelocity(V(0, 4, 0));
    damped.setAngularVelocity(V(0, 4, 0));
    step(60);
    expect(free.getAngularVelocity().y).toBeCloseTo(4, 3);
    // Havok 2.4210 after 1 s; Rapier divides by (1 + d·dt) where Havok multiplies by (1 − d·dt): 2.4312.
    expect(damped.getLinearVelocity().y).toBeCloseTo(2.42, 1);
    expect(damped.getAngularVelocity().y).toBeCloseTo(2.42, 1);
  });
});
