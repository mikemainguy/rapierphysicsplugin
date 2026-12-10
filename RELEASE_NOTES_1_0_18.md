# Release Notes — v1.0.18

## Networked character controller

**What it does:** In networked mode, `RapierCharacterController` now registers a kinematic capsule on the server, with a server-side Rapier `KinematicCharacterController` attached. The server simulation sees the character as a real obstacle and pushes dynamic bodies itself; the client turns off its own impulses so bodies are not pushed twice.

**How it works:** The client sends its position each frame as a `setPosition` input. The server moves the character by the change between successive reported positions (the same per-step movement the client made), so a push matches local mode. If the server's copy falls more than `snapDistance` behind the reported position (for example after being blocked), it teleports to the reported position without applying impulses rather than catching up in one large, hard push.

**New option:** `CharacterControllerConfig.snapDistance` (metres, default `DEFAULT_CC_SNAP_DISTANCE = 0.5`).

**Known limitation:** client and server can still disagree briefly after the character is blocked. A server-authoritative movement-intent protocol is planned.

## Server logging

**What it does:** The server no longer writes to `console.log`. All logging goes through an injectable `Logger` whose shape matches [pino](https://github.com/pinojs/pino). The default prints warnings and errors only.

```ts
import pino from 'pino';
import { PhysicsServer } from '@rapierphysicsplugin/server';

const server = new PhysicsServer(RAPIER, { logger: pino({ level: 'info' }) });
```

**Levels:** `info` for server start, client connect/disconnect and room creation; `debug` for body adds and body events; `trace` for per-tick inputs, kinematic moves and kinematic collisions. Trace diagnostics are skipped entirely when trace is off.

**New exports from `@rapierphysicsplugin/server`:** `Logger`, `LogFn`, `LogLevel`, `PhysicsServerOptions`, `createConsoleLogger`, `defaultLogger`, `silentLogger`. `RoomManager`, `Room` and `PhysicsWorld` take an optional logger as their last constructor argument.

**Removed:** the `debugTickLogging`, `debugKinematicLogging` and `debugCollisionLogging` module flags. They could not be enabled from outside their modules; use the `trace` level instead.

The server entry point and the demo server read `LOG_LEVEL` (default `info`).

## Interpolation fixes

- **Extrapolation no longer snaps back.** When snapshots pause, a moving body is extrapolated by the integral of its decaying velocity, `v·(dt − dt²)`, levelling off at `v·0.25` after 0.5 s. Previously it moved forward and then returned to its last snapshot position.
- **Interpolator diagnostics sample the freshest body.** `getStats()` now reports the body with the most recent snapshot rather than the first body seen, which was often a resting body whose numbers grew without meaning anything.

## Client

- `applyImpulse` accepts an optional `location`. Without one, the impulse is applied at the centre of mass (local and networked plugins).

## Demo

- Overlay shows the sampled body and reports `renderGap: idle` when no body has had an update for over 1 s.
- Removed the `@babylonjs/inspector` import, which needed React and Fluent UI peer dependencies; the inspector toggle now loads it from the Babylon CDN.
- Spawn locations moved to `spawn-locations.ts`; added a monster model.

## Tests

- 786 tests (up from 706 runnable). New suites: kinematic collision and server character controller comparison, character position timing, server logger, pino compatibility. The character controller client suite runs again after a syntax error was fixed.
- `pino` is a dev dependency of the server package, used only to test compatibility.
