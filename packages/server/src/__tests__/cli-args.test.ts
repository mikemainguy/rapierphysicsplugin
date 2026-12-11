import { describe, it, expect } from 'vitest';
import { parseServerCli } from '../cli-args.js';

const run = (argv: string[], env = {}) => {
  const r = parseServerCli(argv, env);
  if (r.kind !== 'run') throw new Error(`expected run, got ${JSON.stringify(r)}`);
  return r.options;
};

describe('npx @rapierphysicsplugin/server arguments', () => {
  it('defaults to port 8080, room demo, info logs, SIMD', () => {
    expect(run([])).toEqual({ port: 8080, rooms: ['demo'], logLevel: 'info', backend: 'wasm-simd' });
  });

  it('reads long and short options; --room repeats and drops duplicates', () => {
    expect(run(['--port', '9000', '-r', 'a', '--room', 'b', '-r', 'a', '-l', 'debug', '-b', 'wasm-compat']))
      .toEqual({ port: 9000, rooms: ['a', 'b'], logLevel: 'debug', backend: 'wasm-compat' });
    expect(run(['--port=0']).port).toBe(0);
  });

  it('falls back to PORT, LOG_LEVEL and PHYSICS_BACKEND; options win over them', () => {
    const env = { PORT: '7000', LOG_LEVEL: 'warn', PHYSICS_BACKEND: 'wasm-compat' };
    expect(run([], env)).toMatchObject({ port: 7000, logLevel: 'warn', backend: 'wasm-compat' });
    expect(run(['-p', '7001', '-l', 'error', '-b', 'wasm-simd'], env)).toMatchObject({ port: 7001, logLevel: 'error', backend: 'wasm-simd' });
  });

  it('help and version', () => {
    expect(parseServerCli(['--help']).kind).toBe('help');
    expect(parseServerCli(['-v']).kind).toBe('version');
  });

  it.each([
    [['--port', 'abc'], /Invalid port/],
    [['--port', '70000'], /Invalid port/],
    [['--port', '-1'], /Invalid port|argument/],
    [['--log-level', 'loud'], /Invalid log level/],
    [['--backend', 'gpu'], /Invalid backend/],
    [['--room', ' '], /cannot be empty/],
    [['--nope'], /Unknown option/],
    [['extra'], /positional/],
  ])('rejects %j', (argv, message) => {
    const r = parseServerCli(argv as string[]);
    expect(r.kind).toBe('error');
    expect(r.kind === 'error' && r.message).toMatch(message);
  });
});
