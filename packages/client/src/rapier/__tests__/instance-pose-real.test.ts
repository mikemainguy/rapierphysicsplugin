/**
 * Thin instances whose matrices carry a rotation, through Babylon's public API
 * with real Rapier. Expected values were measured on Babylon's Havok plugin
 * (2026-12-11, Babylon 8.54.1); the one case where the two differ says so.
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  NullEngine, Scene, Vector3, Quaternion, Matrix, MeshBuilder, PhysicsBody, PhysicsMotionType, PhysicsShapeBox, PhysicsRaycastResult,
} from '@babylonjs/core';
import type { Mesh } from '@babylonjs/core';
import type { PhysicsEngine } from '@babylonjs/core/Physics/v2/physicsEngine';
import { RapierPlugin } from '../plugin.js';

beforeAll(async () => {
  await RAPIER.init();
});

const scenes: Array<{ scene: Scene; engine: NullEngine }> = [];
afterEach(() => {
  for (const { scene, engine } of scenes.splice(0)) { scene.dispose(); engine.dispose(); }
});

const pose = (axis: Vector3, angle: number, x: number) => Matrix.Compose(Vector3.One(), Quaternion.RotationAxis(axis.normalize(), angle), new Vector3(x, 0, 0));
const QUARTER_ABOUT_Z = (x: number) => pose(new Vector3(0, 0, 1), Math.PI / 2, x);
const matrices = (mesh: Mesh) => (mesh as unknown as { _thinInstanceDataStorage: { matrixData: Float32Array } })._thinInstanceDataStorage.matrixData;

/** Four instances of a 4 × 1 × 1 box (long along its own X), each turned differently. */
function world(motion: PhysicsMotionType) {
  const engine = new NullEngine();
  engine.getCaps().instancedArrays = true;
  const scene = new Scene(engine);
  scene.enablePhysics(Vector3.Zero(), new RapierPlugin(RAPIER, Vector3.Zero()) as never);
  scenes.push({ scene, engine });
  const mesh = MeshBuilder.CreateBox('m', { size: 1 }, scene);
  mesh.thinInstanceAdd([
    pose(new Vector3(0, 1, 0), 0, -6), // not turned
    QUARTER_ABOUT_Z(-2), // stands on end
    pose(new Vector3(1, 2, 3), 1, 2),
    pose(new Vector3(-2, 1, 0.5), 3, 6), // nearly a half turn: the matrix's trace is negative
  ]);
  const body = new PhysicsBody(mesh, motion, false, scene);
  body.shape = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(4, 1, 1), scene);
  const physics = scene.getPhysicsEngine() as PhysicsEngine;
  /** Height of the first thing under a ray dropped at x, and which instance it is. */
  const top = (x: number) => {
    const r = new PhysicsRaycastResult();
    physics.raycastToRef(new Vector3(x, 10, 0), new Vector3(x, -10, 0), r);
    return r.hasHit ? { y: r.hitPointWorld.y, index: r.bodyIndex } : null;
  };
  return { mesh, body, physics, top };
}

describe('thin instances take their rotation from their matrix, as on Havok', () => {
  it.each([
    ['not turned', 0, -6, 0.5],
    ['a quarter turn about Z: the long box stands on end', 1, -2, 2],
    ['1 radian about (1, 2, 3)', 2, 2, 0.744],
    ['3 radians about (−2, 1, 0.5)', 3, 6, 0.818],
  ])('%s', (_label, index, x, height) => {
    const w = world(PhysicsMotionType.STATIC);
    w.physics._step(1 / 60);
    const hit = w.top(x)!;
    expect(hit.index).toBe(index);
    expect(hit.y).toBeCloseTo(height, 2);
  });

  it('an instance added later takes its rotation too', () => {
    const w = world(PhysicsMotionType.STATIC);
    w.physics._step(1 / 60);
    w.mesh.thinInstanceAdd(QUARTER_ABOUT_Z(10));
    w.body.updateBodyInstances();
    w.physics._step(1 / 60);
    expect(w.top(10)).toEqual({ y: expect.closeTo(2, 3), index: 4 });
  });

  it('dynamic instances keep their rotation when the bodies are written back to the matrices', () => {
    const w = world(PhysicsMotionType.DYNAMIC);
    const before = Array.from(matrices(w.mesh));
    for (let i = 0; i < 5; i++) w.physics._step(1 / 60);
    const after = matrices(w.mesh);
    for (let i = 0; i < before.length; i++) expect(after[i], `cell ${i}`).toBeCloseTo(before[i], 5);
  });
});

describe('known difference from Havok', () => {
  // Havok's updateBodyInstances re-reads the matrices of existing instances only when the count
  // went down; otherwise an edited matrix is ignored (and, for a moving body, overwritten at the
  // next step). Here updateBodyInstances always moves the bodies to their matrices.
  it('updateBodyInstances moves and turns an existing instance whose matrix was edited (Havok: left where it was)', () => {
    const w = world(PhysicsMotionType.STATIC);
    w.physics._step(1 / 60);
    expect(w.top(-6)!.y).toBeCloseTo(0.5, 3);

    QUARTER_ABOUT_Z(-6).copyToArray(matrices(w.mesh), 0);
    w.mesh.thinInstanceBufferUpdated('matrix');
    w.body.updateBodyInstances();
    w.physics._step(1 / 60);
    expect(w.top(-6)).toEqual({ y: expect.closeTo(2, 3), index: 0 });

    Matrix.Translation(-6, 3, 0).copyToArray(matrices(w.mesh), 0);
    w.body.updateBodyInstances();
    w.physics._step(1 / 60);
    expect(w.top(-6)).toEqual({ y: expect.closeTo(3.5, 3), index: 0 });
  });
});
