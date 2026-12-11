/**
 * Body damping and ANIMATED velocities through the real networked path: a
 * NetworkedRapierPlugin talking to a real PhysicsServer over a WebSocket. The
 * server is authoritative, so each check reads the server's simulation.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { NullEngine, Scene, Vector3, Quaternion, TransformNode, PhysicsBody, PhysicsMotionType, PhysicsShapeBox } from '@babylonjs/core';
import { PhysicsServer, silentLogger } from '@rapierphysicsplugin/server';
import { NetworkedRapierPlugin } from '../plugin.js';

let server: PhysicsServer;
let engine: NullEngine;
let scene: Scene;
let plugin: NetworkedRapierPlugin;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const serverWorld = () => server.getRoomManager().getRoom('demo')!.physicsWorld;
const onServer = (id: string) => serverWorld().getBodyState(id)!;

beforeAll(async () => {
  await RAPIER.init();
  engine = new NullEngine();
  server = new PhysicsServer(RAPIER, { logger: silentLogger });
  await server.start(0);
  server.getRoomManager().createRoom('demo', [], { x: 0, y: 0, z: 0 });
  scene = new Scene(engine);
  ({ plugin } = await NetworkedRapierPlugin.createAsync(
    RAPIER, new Vector3(0, 0, 0), { serverUrl: `ws://localhost:${server.port}`, roomId: 'demo' }, scene,
  ));
  if (!plugin.simulationRunning) plugin.startSimulation();
  await sleep(200);
});
afterAll(() => {
  scene.dispose();
  server.stop();
  engine.dispose();
});

function make(name: string, x: number, type: PhysicsMotionType, before?: (b: PhysicsBody) => void): PhysicsBody {
  const node = new TransformNode(name, scene);
  node.position.set(x, 0, 0);
  node.rotationQuaternion = Quaternion.Identity();
  const b = new PhysicsBody(node, type, false, scene);
  before?.(b);
  b.shape = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(1, 1, 1), scene);
  if (type === PhysicsMotionType.DYNAMIC) b.setMassProperties({ mass: 1 });
  return b;
}

describe('networked damping and ANIMATED velocity reach the server', () => {
  it('damping set before the body is sent, damping changed afterwards, and the default', async () => {
    const free = make('free', 0, PhysicsMotionType.DYNAMIC, (b) => b.setAngularDamping(0)); // goes in the descriptor
    const byDefault = make('byDefault', 5, PhysicsMotionType.DYNAMIC);
    const later = make('later', 10, PhysicsMotionType.DYNAMIC);
    await sleep(300); // bodies reach the server
    later.setLinearDamping(5); // goes as a setDamping input
    later.setAngularDamping(5);
    for (const b of [free, byDefault, later]) {
      b.setAngularVelocity(new Vector3(0, 4, 0));
      b.setLinearVelocity(new Vector3(0, 0, 2));
    }
    await sleep(2000);
    // About 2 s of server time: undamped stays at 4; the default 0.1 gives ~3.3; damping 5 is nearly stopped.
    expect(onServer('free').angVel.y).toBeCloseTo(4, 2);
    expect(onServer('byDefault').angVel.y).toBeGreaterThan(3);
    expect(onServer('byDefault').angVel.y).toBeLessThan(3.6);
    expect(onServer('byDefault').linVel.z).toBeCloseTo(2, 2);
    expect(Math.abs(onServer('later').angVel.y)).toBeLessThan(0.2); // was 4: damping never reached the server
    expect(Math.abs(onServer('later').linVel.z)).toBeLessThan(0.1);
  });

  it('an ANIMATED body given a velocity moves on the server', async () => {
    const lift = make('lift', 20, PhysicsMotionType.ANIMATED);
    await sleep(300);
    lift.setLinearVelocity(new Vector3(0, 1, 0));
    await sleep(1500);
    const y = onServer('lift').position.y;
    expect(y).toBeGreaterThan(1); // about 1.4 m after ~1.4 s (was 0: the velocity was ignored)
    expect(y).toBeLessThan(1.8);
    lift.setLinearVelocity(Vector3.Zero());
    await sleep(300);
    const stopped = onServer('lift').position.y;
    await sleep(300);
    expect(onServer('lift').position.y).toBeCloseTo(stopped, 4);
  });
});
