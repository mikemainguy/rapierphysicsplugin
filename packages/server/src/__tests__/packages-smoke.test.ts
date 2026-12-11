/**
 * Smoke test of what gets published: for each public package, the files
 * `yarn npm publish` would ship (publish:all) include its entry points and nothing but the build, the built
 * entry loads in plain Node with the documented exports, and the two commands run. Needs `yarn build`.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const PUBLIC = ['shared', 'client', 'server', 'cli'] as const;
type PackageName = (typeof PUBLIC)[number];

interface PackageJson {
  name: string;
  version: string;
  private?: boolean;
  main?: string;
  types?: string;
  bin?: Record<string, string>;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}
const dir = (p: PackageName) => join(root, 'packages', p);
const manifest = (p: PackageName): PackageJson => JSON.parse(readFileSync(join(dir(p), 'package.json'), 'utf8'));
const clean = (path: string) => path.replace(/^\.\//, '');

/** Runs a built file with plain Node (no test runner, no TypeScript). */
function node(args: string[], cwd = root, timeout = 20000) {
  const r = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', timeout });
  return { status: r.status, out: r.stdout, err: r.stderr, timedOut: r.error !== undefined };
}

/** The export names of a built entry point, read in a separate plain Node process. */
function exportsOf(p: PackageName): string[] {
  const entry = pathToFileURL(join(dir(p), clean(manifest(p).main!))).href;
  const r = node(['--input-type=module', '-e', `const m = await import(${JSON.stringify(entry)}); console.log(JSON.stringify(Object.keys(m)));`]);
  expect(r.err + (r.status === 0 ? '' : `exit ${r.status}`)).not.toMatch(/Error|exit/);
  return JSON.parse(r.out.trim().split('\n').pop()!);
}

describe('published packages', () => {
  it('all share one version, and depend on each other at exactly that version', () => {
    const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version as string;
    for (const p of PUBLIC) {
      const m = manifest(p);
      expect(m.private, `${m.name} must be publishable`).not.toBe(true);
      expect(m.version, m.name).toBe(version);
      for (const deps of [m.dependencies, m.optionalDependencies, m.peerDependencies]) {
        for (const [name, range] of Object.entries(deps ?? {})) {
          if (name.startsWith('@rapierphysicsplugin/')) expect(range, `${m.name} → ${name}`).toBe(version);
        }
      }
    }
  });

  /** The files `yarn npm publish` would ship (publish:all); npm's own rules differ and are not used. */
  function packed(p: PackageName): Set<string> {
    const out = execFileSync('yarn', ['pack', '--dry-run', '--json'], { cwd: dir(p), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const files = new Set<string>();
    for (const line of out.split('\n')) {
      if (!line.startsWith('{')) continue;
      const entry = JSON.parse(line) as { location?: string };
      if (entry.location) files.add(entry.location);
    }
    return files;
  }

  it.each(PUBLIC)('%s: the files Yarn would publish include its entry points', (p) => {
    const m = manifest(p);
    const files = packed(p);
    const needed = [m.main, m.types, ...Object.values(m.bin ?? {})].filter((f): f is string => !!f).map(clean);
    expect(needed.length).toBeGreaterThan(0);
    for (const f of needed) expect(files.has(f), `${m.name} is missing ${f} (run yarn build)`).toBe(true);
    for (const bin of Object.values(m.bin ?? {})) {
      expect(readFileSync(join(dir(p), clean(bin)), 'utf8').startsWith('#!/usr/bin/env node'), `${bin} needs a shebang`).toBe(true);
    }
  }, 30000);

  it.each(PUBLIC)('%s: only the build is published: no sources, tests or build settings', (p) => {
    const files = [...packed(p)];
    const outsideBuild = files.filter((f) => !f.startsWith('dist/') && !/^(package\.json|README\.md|LICEN[CS]E(\..*)?)$/.test(f));
    expect(outsideBuild, 'files outside dist').toEqual([]);
    expect(files.filter((f) => /(^|\/)__tests__\/|\.test\./.test(f)), 'test files').toEqual([]);
  }, 30000);

  it.each(PUBLIC)('%s: every published module still has a source file', (p) => {
    // tsc never deletes: a module removed from src stays in dist, and would be published, until a clean build.
    const stale = [...packed(p)]
      .filter((f) => f.startsWith('dist/') && f.endsWith('.js'))
      .filter((f) => !existsSync(join(dir(p), 'src', f.slice('dist/'.length).replace(/\.js$/, '.ts'))));
    expect(stale, 'left over from deleted sources: run `yarn clean:build && yarn build`').toEqual([]);
  }, 30000);

  it.each(PUBLIC)('%s: published files import only published files', (p) => {
    // Leaving tests out must not leave a hole: every relative import has to land on a file that ships.
    const files = packed(p);
    const missing: string[] = [];
    for (const file of files) {
      const types = file.endsWith('.d.ts');
      if (!types && !file.endsWith('.js')) continue;
      const text = readFileSync(join(dir(p), file), 'utf8');
      for (const [, spec] of text.matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
        const target = join(dirname(file), types ? spec.replace(/\.js$/, '.d.ts') : spec);
        if (!files.has(target)) missing.push(`${file} → ${spec}`);
      }
    }
    expect(missing).toEqual([]);
  }, 30000);

  it('both publish commands rebuild from nothing, so nothing stale is published', () => {
    const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts as Record<string, string>;
    // The four published packages; the demo's dist is the hosted site and is left alone.
    expect(scripts['clean:build']).toBe('rm -rf ' + PUBLIC.map((p) => `packages/${p}/dist`).join(' ') + ' packages/*/*.tsbuildinfo');
    for (const name of ['publish:all', 'publish:next']) {
      expect(scripts[name], name).toMatch(/&& yarn clean:build && yarn build && .*npm publish/);
    }
    // A test may import a package that the package under test only needs for testing (the client's
    // tests start a real server), so that package has to be built first.
    expect(scripts.build).toContain('--topological-dev');
  });

  it('shared exports what the other packages and users rely on', () => {
    const names = exportsOf('shared');
    for (const n of [
      'MessageType', 'encodeMessage', 'decodeServerMessage', 'loadRapier', 'ComputeBackend', 'detectSIMDSupport',
      'Density', 'defineDensity', 'densityOf', 'Restitution', 'Friction', 'CombineMode',
      'ManagedJoint', 'stepJoints', 'stepKinematicVelocities', 'DEFAULT_ANGULAR_DAMPING', 'applyMassProperties', 'applyFluids',
    ]) expect(names, n).toContain(n);
  });

  it('client exports its documented API', () => {
    expect(exportsOf('client').sort()).toEqual([
      'CharacterSupportedState', 'ClockSyncClient', 'CombineMode', 'Density', 'Friction', 'InputManager', 'Interpolator',
      'NetworkedRapierPlugin', 'PhysicsSyncClient', 'RapierCharacterController', 'RapierPlugin', 'Restitution', 'StateReconciler',
      'blendBodyState', 'createPhysicsPlugin', 'defineDensity', 'densityOf', 'listDensities', 'needsCorrection',
    ].sort());
  });

  it('server exports its documented API', () => {
    expect(exportsOf('server').sort()).toEqual([
      'ClientConnection', 'InputBuffer', 'PhysicsServer', 'PhysicsWorld', 'Room', 'RoomManager', 'SimulationLoop', 'StateManager',
      'createConsoleLogger', 'defaultLogger', 'silentLogger',
    ].sort());
  });

  it('importing the server library from a program called index.js does not start a server', () => {
    // It used to: the entry point ran a server whenever the running script's name ended in index.js.
    const app = mkdtempSync(join(tmpdir(), 'rpp-smoke-'));
    try {
      writeFileSync(join(app, 'package.json'), '{"type":"module"}');
      const entry = pathToFileURL(join(dir('server'), 'dist/index.js')).href;
      writeFileSync(join(app, 'index.js'), `const m = await import(${JSON.stringify(entry)}); console.log('loaded', typeof m.PhysicsServer);`);
      const r = node(['index.js'], app, 10000);
      expect(r.timedOut, 'the program should exit on its own').toBe(false);
      expect(r.status).toBe(0);
      expect(r.out.trim()).toBe('loaded function');
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  }, 20000);
});

describe('release channels', () => {
  const check = (...args: string[]) => node([join(root, 'scripts/check-release-channel.mjs'), ...args]);

  it('publish:all and publish:next both run the channel check first', () => {
    const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts as Record<string, string>;
    expect(scripts['publish:all']).toMatch(/^node scripts\/check-release-channel\.mjs latest && /);
    expect(scripts['publish:all']).not.toContain('--tag');
    expect(scripts['publish:next']).toMatch(/^node scripts\/check-release-channel\.mjs next && /);
    expect(scripts['publish:next']).toMatch(/npm publish --access public --tag next$/);
  });

  it('a stable version goes only to latest, a -next.N version only to next', () => {
    expect(check('latest', '1.2.3').status).toBe(0);
    expect(check('next', '1.2.4-next.0').status).toBe(0);
    const stableToNext = check('next', '1.2.3');
    expect(stableToNext.status).toBe(1);
    expect(stableToNext.err).toContain('1.2.4-next.0');
    const previewToLatest = check('latest', '1.2.4-next.0');
    expect(previewToLatest.status).toBe(1);
    expect(previewToLatest.err).toContain('yarn publish:next');
    for (const bad of [['next', '1.2.4-beta.1'], ['latest', 'banana'], ['stable', '1.2.3']]) expect(check(...bad).status).toBe(1);
  });

  it('the current version suits exactly one channel', () => {
    expect([check('latest').status, check('next').status].sort()).toEqual([0, 1]);
  });
});

describe('commands', () => {
  const serverBin = join(dir('server'), clean(manifest('server').bin!['rapierphysicsplugin-server']));
  const cliBin = join(dir('cli'), clean(manifest('cli').bin!.rapierphysicsplugin));

  it('are built', () => {
    expect(existsSync(serverBin)).toBe(true);
    expect(existsSync(cliBin)).toBe(true);
  });

  it('rapierphysicsplugin-server: --help, --version and a bad option', () => {
    const help = node([serverBin, '--help']);
    expect(help.status).toBe(0);
    expect(help.out).toContain('Usage: npx @rapierphysicsplugin/server');
    const version = node([serverBin, '--version']);
    expect(version.out.trim()).toBe(manifest('server').version);
    const bad = node([serverBin, '--port', 'nope']);
    expect(bad.status).toBe(2);
    expect(bad.err).toContain('Invalid port');
  });

  it('rapierphysicsplugin-server starts, says where it listens, and stops on SIGTERM', async () => {
    const { spawn } = await import('node:child_process');
    const child = spawn(process.execPath, [serverBin, '--port', '0', '--room', 'smoke', '--log-level', 'silent'], { cwd: root });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    const exited = new Promise<number | null>((res) => child.on('exit', (code) => res(code)));
    try {
      const deadline = Date.now() + 15000;
      while (!/listening on ws:\/\/localhost:\d+/.test(out) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
      expect(out).toMatch(/Physics server listening on ws:\/\/localhost:[1-9]\d*/);
      expect(out).toContain('Rooms: smoke');
    } finally {
      child.kill('SIGTERM');
    }
    expect(await exited).toBe(0);
  }, 30000);

  it('rapierphysicsplugin (issue reporter): --help, and a URL without opening a browser', () => {
    const help = node([cliBin, '--help']);
    expect(help.status).toBe(0);
    expect(help.out).toContain('npx @rapierphysicsplugin/cli');
    const url = node([cliBin, '--type', 'bug', '--title', 'Smoke test', '--description', 'nothing', '--no-open', '--no-env']);
    expect(url.status).toBe(0);
    expect(url.out.trim()).toMatch(/^https:\/\/github\.com\/mikemainguy\/rapierphysicsplugin\/issues\/new\?/);
    expect(new URL(url.out.trim()).searchParams.get('title')).toBe('Smoke test');
    const bad = node([cliBin, '--type', 'nonsense', '--title', 'x']);
    expect(bad.status).toBe(1);
    expect(bad.err).toContain('Invalid type');
  });
});
