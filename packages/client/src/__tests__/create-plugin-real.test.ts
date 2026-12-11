/**
 * createPhysicsPlugin, the one-call setup in the README, on real Rapier and a
 * real Babylon scene (local mode) and against a real server (networked mode).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { NullEngine, Scene, Vector3, Quaternion, TransformNode, PhysicsBody, PhysicsMotionType, PhysicsShapeBox } from '@babylonjs/core';
import RAPIER from '@dimforge/rapier3d-compat';
import { ComputeBackend } from '@rapierphysicsplugin/shared';
import { PhysicsServer, silentLogger } from '@rapierphysicsplugin/server';
import { createPhysicsPlugin, RapierPlugin, NetworkedRapierPlugin } from '../index.js';

let engine: NullEngine | null = null;
let server: PhysicsServer | null = null;
afterEach(() => {
  engine?.dispose();
  engine = null;
  server?.stop();
  server = null;
});

function box(scene: Scene, y: number): PhysicsBody {
  const node = new TransformNode('box', scene);
  node.position.y = y;
  node.rotationQuaternion = Quaternion.Identity();
  const body = new PhysicsBody(node, PhysicsMotionType.DYNAMIC, false, scene);
  body.shape = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(1, 1, 1), scene);
  return body;
}
const run = (scene: Scene, n: number) => {
  for (let i = 0; i < n; i++) (scene.getPhysicsEngine() as unknown as { _step(dt: number): void })._step(1 / 60);
};

describe('createPhysicsPlugin', () => {
  it.each([ComputeBackend.WASM_COMPAT, ComputeBackend.WASM_SIMD])('local, %s: enables physics on the scene and bodies fall', async (backend) => {
    engine = new NullEngine();
    const scene = new Scene(engine);
    const { plugin, snapshot } = await createPhysicsPlugin(scene, { backend, defaultDensity: 500 });
    expect(plugin).toBeInstanceOf(RapierPlugin);
    expect(snapshot).toBeUndefined();
    expect(scene.getPhysicsEngine()!.getPhysicsPlugin()).toBe(plugin);
    const body = box(scene, 10);
    expect(body.getMassProperties().mass).toBeCloseTo(500, 3); // the option reached the plugin
    run(scene, 60);
    expect(10 - body.transformNode.position.y).toBeCloseTo(4.9, 0); // ½ g t²
  });

  it('gravity option is used', async () => {
    engine = new NullEngine();
    const scene = new Scene(engine);
    await createPhysicsPlugin(scene, { gravity: new Vector3(0, 0, 0), backend: ComputeBackend.WASM_COMPAT });
    const body = box(scene, 10);
    run(scene, 60);
    expect(body.transformNode.position.y).toBeCloseTo(10, 5);
  });

  it('networked: connects to a real server and returns the room snapshot', async () => {
    await RAPIER.init();
    server = new PhysicsServer(RAPIER, { logger: silentLogger });
    await server.start(0);
    server.getRoomManager().createRoom('demo');
    engine = new NullEngine();
    const scene = new Scene(engine);
    const { plugin, snapshot } = await createPhysicsPlugin(scene, {
      backend: ComputeBackend.WASM_COMPAT,
      networked: { serverUrl: `ws://localhost:${server.port}`, roomId: 'demo' },
    });
    expect(plugin).toBeInstanceOf(NetworkedRapierPlugin);
    expect(snapshot!.bodies).toEqual([]);
    scene.dispose();
  });
});
