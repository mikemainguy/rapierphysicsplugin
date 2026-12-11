/**
 * Mass properties through Babylon's public API on a NullEngine scene with real
 * Rapier. Physics is checked from first principles (an impulse J changes
 * velocity by J/m; an angular impulse L changes spin by L/I, with I = m/6 for a
 * 1 m cube). Conventions follow Babylon's Havok plugin, measured on
 * @babylonjs/havok 1.3.11: default density 1000 kg/m³, inertia reported per
 * unit of mass, user values replace computed ones and survive shape changes.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  NullEngine, Scene, Vector3, Quaternion, Matrix, MeshBuilder, TransformNode, PhysicsBody, PhysicsMotionType,
  PhysicsShapeBox, PhysicsShapeSphere, PhysicsShapeContainer, PhysicsAggregate, PhysicsShapeType,
} from '@babylonjs/core';
import type { PhysicsShape } from '@babylonjs/core';
import { RapierPlugin } from '../plugin.js';
import type { RapierPluginOptions } from '../plugin.js';

let engine: NullEngine;
let scene: Scene;
let plugin: RapierPlugin;

beforeAll(async () => {
  await RAPIER.init();
  engine = new NullEngine();
  engine.getCaps().instancedArrays = true;
});
afterAll(() => engine.dispose());

function fresh(options?: RapierPluginOptions) {
  scene = new Scene(engine);
  plugin = new RapierPlugin(RAPIER, Vector3.Zero(), options);
  scene.enablePhysics(Vector3.Zero(), plugin as never);
}
afterEach(() => scene?.dispose());

const step = () => (scene.getPhysicsEngine() as unknown as { _step(dt: number): void })._step(1 / 60);

let nextX = 0;
const unitBox = () => new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(1, 1, 1), scene);

function dynamicBody(shape: PhysicsShape = unitBox()): PhysicsBody {
  const node = new TransformNode('b', scene);
  node.position.x = (nextX += 10);
  const body = new PhysicsBody(node, PhysicsMotionType.DYNAMIC, false, scene);
  body.shape = shape;
  return body;
}

/** Δv from a 1 N·s impulse through the centre of mass: 1/m. */
function linearResponse(body: PhysicsBody): number {
  const com = body.transformNode.getAbsolutePosition().add(body.getMassProperties().centerOfMass!);
  body.setLinearVelocity(Vector3.Zero());
  body.setAngularVelocity(Vector3.Zero());
  body.applyImpulse(new Vector3(1, 0, 0), com);
  step();
  return body.getLinearVelocity().x;
}

/** ω_z from a 1 N·s impulse 0.5 m from the centre of mass (L = 0.5): 0.5/I. */
function angularResponse(body: PhysicsBody): number {
  const com = body.transformNode.getAbsolutePosition().add(body.getMassProperties().centerOfMass!);
  body.setLinearVelocity(Vector3.Zero());
  body.setAngularVelocity(Vector3.Zero());
  body.setAngularDamping(0); // measure inertia alone, without the default angular damping
  body.applyImpulse(new Vector3(0, 1, 0), com.add(new Vector3(0.5, 0, 0)));
  step();
  return body.getAngularVelocity().z;
}

describe('default density', () => {
  it('is 1000 kg/m³, as in Havok: a 1 m box without a mass weighs 1000 kg', () => {
    fresh();
    const box = unitBox();
    expect(box.density).toBe(1000);
    const body = dynamicBody(box);
    expect(body.getMassProperties().mass).toBeCloseTo(1000, 3);
    expect(linearResponse(body)).toBeCloseTo(1 / 1000, 6);
  });

  it('can be set with the defaultDensity option', () => {
    fresh({ defaultDensity: 1 });
    const body = dynamicBody();
    expect(body.shape!.density).toBe(1);
    expect(body.getMassProperties().mass).toBeCloseTo(1, 5);
    expect(linearResponse(body)).toBeCloseTo(1, 4);
  });

  it('a shape\'s own density wins, and changing it updates the body', () => {
    fresh();
    const body = dynamicBody();
    body.shape!.density = 500;
    expect(body.getMassProperties().mass).toBeCloseTo(500, 3);
  });
});

describe('setMassProperties', () => {
  it('a PhysicsAggregate mass replaces the shape\'s mass (Δv = J/m), with no step needed', () => {
    fresh();
    for (const mass of [1, 2, 10]) {
      const mesh = MeshBuilder.CreateBox('m', { size: 1 }, scene);
      mesh.position.x = (nextX += 10);
      const agg = new PhysicsAggregate(mesh, PhysicsShapeType.BOX, { mass }, scene);
      expect(agg.body.getMassProperties().mass).toBe(mass); // before any step
      expect(linearResponse(agg.body)).toBeCloseTo(1 / mass, 4);
    }
  });

  it('scales the shape\'s inertia to the new mass (ω = L/I, I = m/6)', () => {
    fresh();
    for (const mass of [1, 10]) {
      const body = dynamicBody();
      body.setMassProperties({ mass });
      expect(body.getMassProperties().inertia!.x).toBeCloseTo(1 / 6, 4); // per unit mass
      expect(angularResponse(body)).toBeCloseTo(0.5 / (mass / 6), 3);
    }
  });

  it('takes inertia per unit of mass, as Havok does', () => {
    fresh();
    const body = dynamicBody();
    body.setMassProperties({ mass: 10, inertia: new Vector3(1, 1, 1) });
    expect(body.getMassProperties().inertia!.asArray()).toEqual([1, 1, 1]);
    expect(angularResponse(body)).toBeCloseTo(0.5 / 10, 4); // I = 10 × 1
  });

  it('moves the centre of mass; an impulse through it causes no spin', () => {
    fresh();
    const body = dynamicBody();
    body.setMassProperties({ mass: 2, centerOfMass: new Vector3(0.25, 0, 0) });
    expect(body.getMassProperties().centerOfMass!.x).toBeCloseTo(0.25, 6);
    body.applyImpulse(new Vector3(0, 1, 0), body.transformNode.getAbsolutePosition().add(new Vector3(0.25, 0, 0)));
    step();
    expect(Math.abs(body.getAngularVelocity().z)).toBeLessThan(1e-6);
    expect(body.getLinearVelocity().y).toBeCloseTo(0.5, 4);
  });

  it('each call replaces the last; unset fields come from the shape again', () => {
    fresh();
    const body = dynamicBody();
    body.setMassProperties({ mass: 5 });
    body.setMassProperties({ centerOfMass: new Vector3(0.1, 0, 0) });
    expect(body.getMassProperties().mass).toBeCloseTo(1000, 3);
  });

  it('computeMassProperties reports the shape alone, ignoring the user\'s values', () => {
    fresh();
    const body = dynamicBody();
    body.setMassProperties({ mass: 3 });
    expect(body.computeMassProperties().mass).toBeCloseTo(1000, 3);
    expect(body.getMassProperties().mass).toBe(3);
  });

  it('the user\'s mass survives a shape change; inertia comes from the new shape', () => {
    fresh();
    const body = dynamicBody();
    body.setMassProperties({ mass: 10 });
    body.shape = new PhysicsShapeSphere(Vector3.Zero(), 1, scene);
    const p = body.getMassProperties();
    expect(p.mass).toBe(10);
    expect(p.inertia!.x).toBeCloseTo(0.4, 4); // solid sphere: 2/5 r² per unit mass
    expect(angularResponse(body)).toBeCloseTo(0.5 / (10 * 0.4), 3);
  });

  it('a density change does not undo the user\'s mass', () => {
    fresh();
    const body = dynamicBody();
    body.setMassProperties({ mass: 4 });
    body.shape!.density = 50;
    expect(body.getMassProperties().mass).toBe(4);
    expect(linearResponse(body)).toBeCloseTo(0.25, 4);
  });
});

describe('containers', () => {
  it('sum their parts, each weighted by its own density', () => {
    fresh();
    const container = new PhysicsShapeContainer(scene);
    const light = unitBox();
    const heavy = unitBox();
    heavy.density = 3000;
    container.addChildFromParent(new TransformNode('p', scene), light, new TransformNode('l', scene));
    const right = new TransformNode('r', scene);
    right.position.x = 2;
    container.addChildFromParent(new TransformNode('p2', scene), heavy, right);
    const body = dynamicBody(container);
    const p = body.getMassProperties();
    expect(p.mass).toBeCloseTo(4000, 2);
    expect(p.centerOfMass!.x).toBeCloseTo(1.5, 4); // (0×1000 + 2×3000) / 4000
  });

  it('a user mass counts once for the whole container', () => {
    fresh();
    const container = new PhysicsShapeContainer(scene);
    container.addChildFromParent(new TransformNode('p', scene), unitBox(), new TransformNode('a', scene));
    const b = new TransformNode('b', scene);
    b.position.x = 2;
    container.addChildFromParent(new TransformNode('p2', scene), unitBox(), b);
    const body = dynamicBody(container);
    body.setMassProperties({ mass: 6 });
    expect(linearResponse(body)).toBeCloseTo(1 / 6, 4);
  });
});

describe('thin instances', () => {
  function instanced() {
    const m = MeshBuilder.CreateBox('inst', { size: 1 }, scene);
    m.thinInstanceAdd([Matrix.Translation(-3, 0, 0), Matrix.Translation(3, 0, 0)]);
    const body = new PhysicsBody(m, PhysicsMotionType.DYNAMIC, false, scene);
    body.shape = unitBox();
    return { m, body };
  }

  it('setMassProperties applies to every instance, or to one by index', () => {
    fresh();
    const { body } = instanced();
    body.setMassProperties({ mass: 2 });
    expect(body.getMassProperties(0).mass).toBe(2);
    expect(body.getMassProperties(1).mass).toBe(2);
    plugin.setMassProperties(body, { mass: 7 }, 1);
    expect(body.getMassProperties(0).mass).toBe(2);
    expect(body.getMassProperties(1).mass).toBe(7);
  });

  it('instances added later take the user\'s mass from instance 0, as in Havok', () => {
    fresh();
    const { m, body } = instanced();
    body.setMassProperties({ mass: 2 });
    m.thinInstanceAdd(Matrix.Translation(0, 0, 6));
    plugin.updateBodyInstances(body, m);
    expect(body.getMassProperties(2).mass).toBe(2);
  });
});
