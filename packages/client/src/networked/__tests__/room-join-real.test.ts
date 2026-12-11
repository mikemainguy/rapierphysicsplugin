/**
 * Joining and creating rooms against a real PhysicsServer over a real
 * WebSocket: a refused request fails with the server's reason instead of
 * waiting forever, and so does a connection that goes away mid-request.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { NullEngine, Scene, Vector3 } from '@babylonjs/core';
import { PhysicsServer, silentLogger } from '@rapierphysicsplugin/server';
import { PhysicsSyncClient } from '../../sync/sync-client.js';
import { NetworkedRapierPlugin } from '../plugin.js';

let server: PhysicsServer;
let url: string;
let engine: NullEngine;
const clients: PhysicsSyncClient[] = [];

beforeAll(async () => {
  await RAPIER.init();
  engine = new NullEngine();
  server = new PhysicsServer(RAPIER, { logger: silentLogger });
  await server.start(0);
  server.getRoomManager().createRoom('demo');
  url = `ws://localhost:${server.port}`;
});
afterAll(() => {
  server.stop();
  engine.dispose();
});
afterEach(() => {
  for (const c of clients.splice(0)) c.disconnect();
});

/** Settles within `ms`, or fails the test with 'still waiting' (the old behaviour). */
function within<T>(promise: Promise<T>, ms = 3000): Promise<T> {
  return Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('still waiting')), ms))]);
}

async function connected(): Promise<PhysicsSyncClient> {
  const c = new PhysicsSyncClient();
  clients.push(c);
  await c.connect(url);
  return c;
}

const connectionCount = () => (server as unknown as { connections: Map<string, unknown> }).connections.size;

describe('room requests against a real server', () => {
  it('joining a room that exists still works', async () => {
    const c = await connected();
    const snapshot = await within(c.joinRoom('demo'));
    expect(snapshot.bodies).toEqual([]);
  });

  it('joining a room that does not exist fails with the server\'s reason', async () => {
    const c = await connected();
    await expect(within(c.joinRoom('nope'))).rejects.toThrow('Room "nope" not found');
  });

  it('creating a room that already exists fails with the server\'s reason', async () => {
    const c = await connected();
    await expect(within(c.createRoom('demo', []))).rejects.toThrow(/already exists/);
  });

  it('after a refusal the same client can still join a real room', async () => {
    const c = await connected();
    await expect(within(c.joinRoom('nope'))).rejects.toThrow('not found');
    await expect(within(c.joinRoom('demo'))).resolves.toBeDefined();
  });

  it('disconnecting while a join is pending fails it', async () => {
    const c = await connected();
    const join = c.joinRoom('demo');
    c.disconnect();
    await expect(within(join)).rejects.toThrow('Disconnected before the server answered');
  });

  it('the server going away while a join is pending fails it', async () => {
    const other = new PhysicsServer(RAPIER, { logger: silentLogger });
    await other.start(0);
    const c = new PhysicsSyncClient();
    clients.push(c);
    await c.connect(`ws://localhost:${other.port}`);
    const join = c.joinRoom('demo'); // no such room there either, but the server is gone first
    other.stop();
    await expect(within(join)).rejects.toThrow(/Connection closed|not found/);
  });

  it('NetworkedRapierPlugin.createAsync rejects for an unknown room and closes its connection', async () => {
    const scene = new Scene(engine);
    const before = connectionCount();
    await expect(within(NetworkedRapierPlugin.createAsync(
      RAPIER, new Vector3(0, -9.81, 0), { serverUrl: url, roomId: 'nope' }, scene,
    ))).rejects.toThrow('Room "nope" not found');
    await new Promise((r) => setTimeout(r, 200));
    expect(connectionCount()).toBe(before);
    scene.dispose();
  });
});
