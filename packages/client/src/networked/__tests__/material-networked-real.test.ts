/**
 * Friction and restitution through the real networked path: two
 * NetworkedRapierPlugins and a real PhysicsServer over WebSockets. The server
 * simulates, so each check reads the server's colliders and its simulation.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  NullEngine, Scene, Vector3, Quaternion, TransformNode, PhysicsBody, PhysicsMotionType, PhysicsShapeBox, PhysicsShapeSphere, PhysicsMaterialCombineMode,
} from '@babylonjs/core';
import type { PhysicsShape } from '@babylonjs/core';
import { PhysicsServer, silentLogger } from '@rapierphysicsplugin/server';
import { NetworkedRapierPlugin } from '../plugin.js';

let server: PhysicsServer;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const room = () => server.getRoomManager().getRoom('demo')!;
const onServer = (id: string) => room().physicsWorld.getBodyState(id)!;
function serverCollider(id: string) {
  const ctx = (room().physicsWorld as unknown as { ctx: { colliderMap: Map<string, RAPIER.Collider[]> } }).ctx;
  const c = ctx.colliderMap.get(id)![0];
  return { friction: c.friction(), restitution: c.restitution(), frictionRule: c.frictionCombineRule(), restitutionRule: c.restitutionCombineRule() };
}

interface Client { engine: NullEngine; scene: Scene; plugin: NetworkedRapierPlugin }
const clients: Client[] = [];
async function join(): Promise<Client> {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const { plugin } = await NetworkedRapierPlugin.createAsync(
    RAPIER, new Vector3(0, -9.81, 0), { serverUrl: `ws://localhost:${server.port}`, roomId: 'demo' }, scene,
  );
  const c = { engine, scene, plugin };
  clients.push(c);
  return c;
}
let a: Client;
let b: Client;

beforeAll(async () => {
  await RAPIER.init();
  server = new PhysicsServer(RAPIER, { logger: silentLogger });
  await server.start(0);
  server.getRoomManager().createRoom('demo', [], { x: 0, y: -9.81, z: 0 });
  a = await join();
  b = await join();
  if (!a.plugin.simulationRunning) a.plugin.startSimulation();
  await sleep(200);
});
afterAll(() => {
  for (const c of clients) { c.scene.dispose(); c.engine.dispose(); }
  server.stop();
});

function make(name: string, x: number, y: number, type: PhysicsMotionType, shape: PhysicsShape): PhysicsBody {
  const node = new TransformNode(name, a.scene);
  node.position.set(x, y, 0);
  node.rotationQuaternion = Quaternion.Identity();
  const body = new PhysicsBody(node, type, false, a.scene);
  body.shape = shape;
  if (type === PhysicsMotionType.DYNAMIC) body.setMassProperties({ mass: 1 });
  return body;
}
const floorShape = () => new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(4, 1, 4), a.scene);
const ballShape = () => new PhysicsShapeSphere(Vector3.Zero(), 0.5, a.scene);
const shapeAt = (c: Client, id: string) => (c.plugin as unknown as { idToBody: Map<string, PhysicsBody> }).idToBody.get(id)!.shape!;
const R = RAPIER.CoefficientCombineRule;

describe('a material changed after the body was sent reaches the server', () => {
  it('friction, restitution and combine modes, and the other clients\' copies', async () => {
    const floor = floorShape();
    floor.material = { friction: 0.2, restitution: 0.1 }; // same tick as the body: in its descriptor
    make('f1', 0, -0.5, PhysicsMotionType.STATIC, floor);
    await sleep(400);
    expect(serverCollider('f1')).toEqual({ friction: expect.closeTo(0.2, 5), restitution: expect.closeTo(0.1, 5), frictionRule: R.Min, restitutionRule: R.Max });

    const updates = vi.spyOn(room(), 'updateBody');
    floor.material = { friction: 0.9, restitution: 0.6, frictionCombine: PhysicsMaterialCombineMode.MAXIMUM, restitutionCombine: PhysicsMaterialCombineMode.MULTIPLY };
    await sleep(300);
    expect(serverCollider('f1')).toEqual({ friction: expect.closeTo(0.9, 5), restitution: expect.closeTo(0.6, 5), frictionRule: R.Max, restitutionRule: R.Multiply });
    expect(shapeAt(b, 'f1').material).toMatchObject({ friction: 0.9, restitution: 0.6, frictionCombine: PhysicsMaterialCombineMode.MAXIMUM, restitutionCombine: PhysicsMaterialCombineMode.MULTIPLY });

    // As in local mode, a material without combine modes goes back to Babylon's defaults, and one without a value keeps it.
    floor.material = { friction: 0.3 };
    await sleep(300);
    expect(serverCollider('f1')).toEqual({ friction: expect.closeTo(0.3, 5), restitution: expect.closeTo(0.6, 5), frictionRule: R.Min, restitutionRule: R.Max });
    expect(updates).toHaveBeenCalledTimes(2); // B applied both without sending them back
    updates.mockRestore();

    const late = await join();
    await sleep(400);
    expect(shapeAt(late, 'f1').material).toMatchObject({ friction: 0.3, restitution: 0.6 });
    expect(shapeAt(late, 'f1').material.frictionCombine).toBeUndefined();
  });

  it('a ball made bouncy after it was sent bounces on the server', async () => {
    make('f2', 20, -0.5, PhysicsMotionType.STATIC, floorShape());
    const dull = ballShape();
    make('dull', 19, 3, PhysicsMotionType.DYNAMIC, dull);
    const bouncy = ballShape();
    make('bouncy', 21, 3, PhysicsMotionType.DYNAMIC, bouncy);
    await sleep(100); // both are on the server, still falling
    bouncy.material = { friction: 0.5, restitution: 0.9 };
    let dullTop = 0, bouncyTop = 0, landed = false;
    for (let i = 0; i < 60; i++) {
      await sleep(25);
      if (onServer('dull').position.y < 0.7) landed = true;
      if (landed) {
        dullTop = Math.max(dullTop, onServer('dull').position.y);
        bouncyTop = Math.max(bouncyTop, onServer('bouncy').position.y);
      }
    }
    expect(landed).toBe(true);
    expect(dullTop).toBeLessThan(0.8); // restitution 0: stays down
    expect(bouncyTop).toBeGreaterThan(1.5); // about 2.5 m back up from a 2.5 m drop at 0.9
  });
});
