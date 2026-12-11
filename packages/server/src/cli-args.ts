import { parseArgs } from 'node:util';
import type { LogLevel } from './logger.js';

export type Backend = 'wasm-simd' | 'wasm-compat';

export interface ServerCliOptions {
  port: number;
  rooms: string[];
  logLevel: LogLevel;
  backend: Backend;
}

export type ParsedServerCli =
  | { kind: 'run'; options: ServerCliOptions }
  | { kind: 'help' }
  | { kind: 'version' }
  | { kind: 'error'; message: string };

const LOG_LEVELS: readonly LogLevel[] = ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'];
const BACKENDS: readonly Backend[] = ['wasm-simd', 'wasm-compat'];

export const SERVER_CLI_USAGE = `Usage: npx @rapierphysicsplugin/server [options]

Runs a Rapier physics server that NetworkedRapierPlugin clients connect to.

Options:
  -p, --port <n>         Port to listen on (default 8080, or $PORT)
  -r, --room <id>        Room to create; repeat for more (default: demo)
  -l, --log-level <lvl>  trace, debug, info, warn, error, fatal or silent
                         (default info, or $LOG_LEVEL)
  -b, --backend <name>   wasm-simd or wasm-compat (default wasm-simd, or
                         $PHYSICS_BACKEND; falls back to wasm-compat)
  -h, --help             Show this help
  -v, --version          Show the version

Clients join with serverUrl ws://<host>:<port> and one of the rooms. The server
speaks plain ws://; pages served over https need a wss:// address in front of it
(a TLS reverse proxy or tunnel). There is no authentication.`;

/** Reads the command line (without the node and script entries) and the environment. */
export function parseServerCli(argv: string[], env: Record<string, string | undefined> = {}): ParsedServerCli {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        port: { type: 'string', short: 'p' },
        room: { type: 'string', short: 'r', multiple: true },
        'log-level': { type: 'string', short: 'l' },
        backend: { type: 'string', short: 'b' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    }));
  } catch (err) {
    return { kind: 'error', message: (err as Error).message };
  }
  if (values.help) return { kind: 'help' };
  if (values.version) return { kind: 'version' };

  const portText = values.port ?? env.PORT ?? '8080';
  const port = Number(portText);
  if (!/^\d+$/.test(portText) || port > 65535) return { kind: 'error', message: `Invalid port "${portText}": use a number from 0 to 65535` };

  const rooms = [...new Set((values.room ?? ['demo']).map((r) => r.trim()))];
  if (rooms.some((r) => r === '')) return { kind: 'error', message: 'Room ids cannot be empty' };

  const logLevel = (values['log-level'] ?? env.LOG_LEVEL ?? 'info') as LogLevel;
  if (!LOG_LEVELS.includes(logLevel)) return { kind: 'error', message: `Invalid log level "${logLevel}": use one of ${LOG_LEVELS.join(', ')}` };

  const backend = (values.backend ?? env.PHYSICS_BACKEND ?? 'wasm-simd') as Backend;
  if (!BACKENDS.includes(backend)) return { kind: 'error', message: `Invalid backend "${backend}": use ${BACKENDS.join(' or ')}` };

  return { kind: 'run', options: { port, rooms, logLevel, backend } };
}
