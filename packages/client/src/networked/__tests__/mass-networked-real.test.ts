/**
 * Mass and density through the real networked path: a NetworkedRapierPlugin
 * and a real PhysicsServer over a WebSocket. The server simulates, so each
 * check reads the server's rigid bodies.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { NullEngine, Scene, Vector3, Quaternion, TransformNode, PhysicsBody, PhysicsMotionType, PhysicsShapeBox } from '@babylonjs/core';
import type { PhysicsShape } from '@babylonjs/core';
import { PhysicsServer, silentLogger } from '@rapierphysicsplugin/server';
import { MessageType } from '@rapierphysicsplugin/shared';
import type { BodyDescriptor } from '@rapierphysicsplugin/shared';
import { NetworkedRapierPlugin } from '../plugin.js';

let server: PhysicsServer;
let engine: NullEngine;
let scene: Scene;
let plugin: NetworkedRapierPlugin;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const room = () => server.getRoomManager().getRoom('demo')!;
/** The server's rigid body: mass, centre of mass in body space, and principal inertia. */
function onServer(id: string) {
  const ctx = (room().physicsWorld as unknown as { ctx: { bodyMap: Map<string, RAPIER.RigidBody> } }).ctx;
  const rb = ctx.bodyMap.get(id)!;
  const com = rb.localCom(), inertia = rb.principalInertia();
  return { mass: rb.mass(), com: { x: com.x, y: com.y, z: com.z }, inertia: { x: inertia.x, y: inertia.y, z: inertia.z } };
}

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

/** A 2 × 1 × 1 box: 2 m³, so 2000 kg at the default density. */
function make(name: string, x: number): { body: PhysicsBody; shape: PhysicsShape } {
  const node = new TransformNode(name, scene);
  node.position.set(x, 0, 0);
  node.rotationQuaternion = Quaternion.Identity();
  const body = new PhysicsBody(node, PhysicsMotionType.DYNAMIC, false, scene);
  const shape = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(2, 1, 1), scene);
  body.shape = shape;
  return { body, shape };
}
const local = (body: PhysicsBody) => body.getMassProperties();

describe('mass properties changed after the body was sent reach the server', () => {
  it('as it is made: the server has the same mass, centre of mass and inertia as the client', async () => {
    const { body } = make('m0', 0);
    await sleep(300);
    expect(onServer('m0').mass).toBeCloseTo(2000, 2);
    expect(onServer('m0').mass).toBeCloseTo(local(body).mass!, 3);
    expect(onServer('m0').inertia.x).toBeCloseTo(local(body).inertia!.x * 2000, 1);
  });

  it('a density changed later', async () => {
    const { body, shape } = make('m1', 10);
    await sleep(300);
    shape.density = 250;
    expect(local(body).mass).toBeCloseTo(500, 3);
    await sleep(300);
    expect(onServer('m1').mass).toBeCloseTo(500, 2); // was 2000: the density never left the client
    expect(onServer('m1').inertia.y).toBeCloseTo(local(body).inertia!.y * 500, 1);
  });

  it('setMassProperties called later: mass, centre of mass and inertia', async () => {
    const { body } = make('m2', 20);
    await sleep(300);
    body.setMassProperties({ mass: 7, centerOfMass: new Vector3(0.5, 0, 0), inertia: new Vector3(1, 2, 3) });
    await sleep(300);
    const s = onServer('m2');
    expect(s.mass).toBeCloseTo(7, 4); // was 2000
    expect(s.com).toEqual({ x: expect.closeTo(0.5, 4), y: expect.closeTo(0, 4), z: expect.closeTo(0, 4) });
    expect(s.inertia).toEqual({ x: expect.closeTo(7, 3), y: expect.closeTo(14, 3), z: expect.closeTo(21, 3) }); // per unit of mass × 7

    // Each call replaces the one before: back to the shape's own centre and inertia, at 3 kg.
    body.setMassProperties({ mass: 3 });
    await sleep(300);
    expect(onServer('m2').mass).toBeCloseTo(3, 4);
    expect(onServer('m2').com.x).toBeCloseTo(0, 4);
    expect(onServer('m2').inertia.x).toBeCloseTo(local(body).inertia!.x * 3, 3);
  });

  it('a lighter body is pushed faster by the same impulse on the server', async () => {
    const { body } = make('m3', 30);
    await sleep(300);
    body.setMassProperties({ mass: 2 });
    await sleep(200);
    body.applyImpulse(new Vector3(0, 0, 4), body.transformNode.position);
    await sleep(300);
    expect(room().physicsWorld.getBodyState('m3')!.linVel.z).toBeCloseTo(2, 1); // 4 N·s on 2 kg (on 2000 kg: 0.002)
  });

  it('a client that joins later is sent the body with its mass as it is now', async () => {
    const { body } = make('m4', 40);
    await sleep(300);
    body.setMassProperties({ mass: 11 });
    await sleep(300);
    const ws = new (await import('ws')).WebSocket(`ws://localhost:${server.port}`);
    const { encodeMessage, decodeServerMessage } = await import('@rapierphysicsplugin/shared');
    const joined = await new Promise<{ bodies?: BodyDescriptor[] }>((resolve) => {
      ws.on('open', () => ws.send(encodeMessage({ type: MessageType.JOIN_ROOM, roomId: 'demo' })));
      ws.on('message', (data: Buffer) => {
        try {
          const m = decodeServerMessage(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
          if (m.type === MessageType.ROOM_JOINED) resolve(m as { bodies?: BodyDescriptor[] });
        } catch { /* binary state */ }
      });
    });
    ws.close();
    expect(joined.bodies!.find((b) => b.id === 'm4')!.mass).toBeCloseTo(11, 5);
  });
});
