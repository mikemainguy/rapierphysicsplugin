import { loadRapier, ComputeBackend } from '@rapierphysicsplugin/shared';
import { PhysicsServer, createConsoleLogger, type LogLevel } from '@rapierphysicsplugin/server';

const backend = (process.env.PHYSICS_BACKEND as ComputeBackend) ?? ComputeBackend.WASM_SIMD;
const RAPIER = await loadRapier({ backend });

// LOG_LEVEL=debug or trace shows per-body and per-tick diagnostics.
const level = (process.env.LOG_LEVEL as LogLevel | undefined) ?? 'info';
const server = new PhysicsServer(RAPIER, { logger: createConsoleLogger(level) });
await server.start(8080);

const roomManager = server.getRoomManager();

roomManager.createRoom('demo');

console.log('Demo room "demo" created (empty — bodies added via client messages)');
console.log('Waiting for clients...');

process.on('SIGINT', () => {
  console.log('\nShutting down...');
  server.stop();
  process.exit(0);
});
