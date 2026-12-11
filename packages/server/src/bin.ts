#!/usr/bin/env node
/** `npx @rapierphysicsplugin/server`: starts a physics server from the command line. */
import { readFileSync } from 'node:fs';
import { loadRapier, ComputeBackend } from '@rapierphysicsplugin/shared';
import { PhysicsServer } from './server.js';
import { createConsoleLogger } from './logger.js';
import { parseServerCli, SERVER_CLI_USAGE } from './cli-args.js';
import type { ServerCliOptions } from './cli-args.js';

const parsed = parseServerCli(process.argv.slice(2), process.env);
if (parsed.kind === 'help') {
  console.log(SERVER_CLI_USAGE);
  process.exit(0);
}
if (parsed.kind === 'version') {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  console.log(pkg.version);
  process.exit(0);
}
if (parsed.kind === 'error') {
  console.error(`${parsed.message}\n\n${SERVER_CLI_USAGE}`);
  process.exit(2);
}

async function main(options: ServerCliOptions): Promise<void> {
  const { port, rooms, logLevel, backend } = options;
  const RAPIER = await loadRapier({ backend: backend === 'wasm-simd' ? ComputeBackend.WASM_SIMD : ComputeBackend.WASM_COMPAT });
  const server = new PhysicsServer(RAPIER, { logger: createConsoleLogger(logLevel) });
  try {
    await server.start(port);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    console.error(code === 'EADDRINUSE' ? `Port ${port} is already in use; pick another with --port.` : `Could not start: ${(err as Error).message}`);
    process.exit(1);
  }
  for (const room of rooms) server.getRoomManager().createRoom(room);
  console.log(`Physics server listening on ws://localhost:${server.port}`);
  console.log(`Rooms: ${rooms.join(', ')}`);
  console.log('Ctrl+C to stop.');

  const shutdown = () => {
    console.log('\nShutting down...');
    server.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main(parsed.options);
