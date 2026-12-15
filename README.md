# Rapier Physics Plugin

A networked physics synchronization system built on [Rapier](https://rapier.rs/) (WASM) and [BabylonJS](https://www.babylonjs.com/). The server runs an authoritative Rapier physics simulation and broadcasts state to connected browser clients over WebSocket, where bodies are rendered with interpolated 60Hz motion.

## Project Structure

```
packages/
  shared/   — Types, protocol definitions, serialization (used by all packages)
  server/   — Authoritative physics server (Rapier + WebSocket)
  client/   — BabylonJS plugin, sync client, interpolation, clock sync
  demo/     — Browser demo (Vite + BabylonJS) and demo physics server setup
```

## Installation

Install the umbrella package to get all components at once:

```bash
npm install rapierphysicsplugin
```

This pulls in `@rapierphysicsplugin/shared`, `@rapierphysicsplugin/client`, `@rapierphysicsplugin/server`, and `@rapierphysicsplugin/cli`. Then import from individual packages:

```ts
import { NetworkedRapierPlugin } from '@rapierphysicsplugin/client';
import { PhysicsServer } from '@rapierphysicsplugin/server';
import { loadRapier } from '@rapierphysicsplugin/shared';
```

Or install only what you need:

```bash
npm install @rapierphysicsplugin/client   # BabylonJS plugin + sync
npm install @rapierphysicsplugin/server   # Authoritative physics server
npm install @rapierphysicsplugin/shared   # Types, protocol, serialization
```

### Release channels

npm carries two channels:

| Channel | Install | What it is |
|---|---|---|
| `latest` | `npm install @rapierphysicsplugin/client` | Stable releases, published sparingly. Each has release notes and a `vX.Y.Z` tag. |
| `next` | `npm install @rapierphysicsplugin/client@next` | Recent work from `main`, published more often as `X.Y.Z-next.N`. It passes the same tests but may change before the stable release. |

Use the same channel and version for every `@rapierphysicsplugin` package, and for the server your clients connect to: the client and server must match. To run a `next` server: `npx @rapierphysicsplugin/server@next`.

## Prerequisites

- **Node.js** v20+ (developed on v22)
- **npm** (ships with Node)

## Quick Start

```bash
# 1. Install dependencies (npm workspaces handles all packages)
npm install

# 2. Build all packages (shared must build before server/client)
npm run build

# 3. Start the demo physics server (port 8080)
npm run server --workspace=packages/demo

# 4. In a second terminal, start the Vite dev server (port 5173)
npm run dev --workspace=packages/demo

# 5. Open http://localhost:5173 in your browser
```

## Running a physics server

Networked clients need a server. You don't need this repository to run one:

```bash
npx @rapierphysicsplugin/server                    # ws://localhost:8080, room "demo"
npx @rapierphysicsplugin/server --port 9000 --room demo --room lab --log-level debug
```

| Option | Default | |
|--------|---------|---|
| `-p, --port` | `8080` or `$PORT` | `0` picks a free port |
| `-r, --room` | `demo` | Repeat for more rooms; clients can only join rooms created here |
| `-l, --log-level` | `info` or `$LOG_LEVEL` | `trace`, `debug`, `info`, `warn`, `error`, `fatal`, `silent` |
| `-b, --backend` | `wasm-simd` or `$PHYSICS_BACKEND` | `wasm-compat`; SIMD falls back to compat if unavailable |

Inside this repository, `yarn workspace @rapierphysicsplugin/demo server` runs the same command and takes the same options. To embed the server in your own Node program, use `PhysicsServer` from `@rapierphysicsplugin/server`.

## Build

```bash
# Build everything
npm run build

# Build individual packages
npm run build --workspace=packages/shared
npm run build --workspace=packages/server
npm run build --workspace=packages/client
```

Build order matters: **shared** must be built before **server** and **client**, since both depend on it. The demo has no build step (Vite serves it directly).

After modifying `packages/client/src/` or `packages/shared/src/`, rebuild those packages and clear Vite's cache for the demo to pick up changes:

```bash
npm run build --workspace=packages/shared
npm run build --workspace=packages/client
rm -rf packages/demo/node_modules/.vite
```

## Server logging

The server logs through an injectable logger instead of `console.log`. By default it prints warnings and errors only. Its interface matches [pino](https://github.com/pinojs/pino), so for production pass a pino logger:

```ts
import pino from 'pino';
import { PhysicsServer } from '@rapierphysicsplugin/server';

const server = new PhysicsServer(RAPIER, { logger: pino({ level: 'info' }) });
```

Or use the built-in console logger: `createConsoleLogger('debug')`. Levels: `info` for connections and rooms, `debug` for per-body events, `trace` for per-tick and per-collision diagnostics (skipped entirely when disabled). The `npx @rapierphysicsplugin/server` command reads `LOG_LEVEL` (default `info`), or `--log-level`.

## Mass and materials

A body's mass is its shape's volume × density, unless you give it a mass (for example `new PhysicsAggregate(mesh, type, { mass: 2 })`, which replaces the computed mass, as with Havok). The default density is 1000 kg/m³, the same as Babylon's Havok plugin, so a 1 m box without a mass weighs 1000 kg.

Named densities for common materials are in kg/m³ and assume a scene in metres:

```ts
import { Density, defineDensity, densityOf } from '@rapierphysicsplugin/client';

const head = new PhysicsShapeBox(center, rotation, new Vector3(0.2, 0.2, 0.2), scene);
head.density = Density.STEEL;            // 0.008 m³ × 7850 = 62.8 kg
handle.density = Density.OAK;

defineDensity('balsa', 160);             // add your own (or override a built-in)
shape.density = densityOf('balsa');      // look any name up, case-insensitive
```

Built in: `HELIUM`, `AIR`, `FEATHERS`, `FOAM`, `BALSA`, `CORK`, `PINE`, `OAK`, `ICE`, `WATER`, `PLASTIC`, `RUBBER`, `CONCRETE`, `GLASS`, `ALUMINIUM`, `STONE`, `STEEL`, `IRON`, `COPPER`, `LEAD`, `GOLD`.

`PhysicsAggregate` always sets a mass (0 makes the body static), so for a mass from density create a `PhysicsBody` and give it a shape with a `density`.

Density sets mass only. In a vacuum (the default) a feather falls as fast as steel; see [Air and water](#air-and-water) for drag and buoyancy. Density matters when bodies collide, push each other or are joined, and it weights the parts of a container shape (a steel head on an oak handle balances towards the head).

Options:
- `defaultDensity`, for shapes without one: on `createPhysicsPlugin`, `RapierPlugin`, the networked plugin config and `PhysicsServer`. Use the same value on clients and server; `1` gives the behaviour before 1.0.21.
- `massRatioWarning` (default `1000`, or `false`): logs one warning when two moving bodies whose masses differ by more than this touch. Very uneven masses, such as steel resting on feathers, can make the solver jitter.

## Friction and restitution

Set them with Babylon's `PhysicsMaterial` (`shape.material = { friction, restitution }`, or the `PhysicsAggregate` options). When two bodies touch, their values are combined as Babylon documents, the same as Havok: restitution takes the larger of the two (a bouncy ball keeps its bounce on any floor) and friction the smaller (rubber on ice slides like ice). Use `restitutionCombine` / `frictionCombine` to choose another rule.

Rough reference values, for a material against a hard or similar surface:

```ts
import { Restitution, Friction } from '@rapierphysicsplugin/client';

ball.material = { restitution: Restitution.BASKETBALL, friction: Friction.RUBBER };
floor.material = { restitution: Restitution.WOOD, friction: Friction.WOOD };
```

Restitution: `NONE`, `CLAY`, `FOAM`, `WOOD`, `BASEBALL`, `STEEL`, `PLASTIC`, `GLASS`, `TENNIS_BALL`, `BASKETBALL`, `GOLF_BALL`, `RUBBER`, `SUPERBALL`. Friction: `NONE`, `ICE`, `TEFLON`, `WOOD`, `PLASTIC`, `GLASS`, `STEEL`, `STONE`, `CONCRETE`, `RUBBER`.

Differences from Havok:
- **Mixed combine modes.** When two materials ask for different rules, Babylon uses the later one in `PhysicsMaterialCombineMode` (geometric mean, minimum, maximum, arithmetic mean, multiply). Rapier ranks them differently, so three pairs combine differently: arithmetic mean against minimum or maximum, and multiply against maximum. For example, a ball with `restitutionCombine: MULTIPLY` on a floor with the default (maximum) bounces with the maximum. Rapier has no geometric mean, so it uses the arithmetic mean, which is close. The first time such a pair touches, one warning is logged; `materialWarnings: false` turns it off (on `createPhysicsPlugin`, `RapierPlugin` and `PhysicsServer`).
- **No static friction.** Rapier has one friction coefficient, so `staticFriction` is ignored: a body starts sliding at `friction`. Setting a different `staticFriction` logs one warning.
- **Bounces keep all their energy.** With restitution 1 a ball returns to its drop height; on Havok it loses about 3% per bounce.

## Air and water

By default bodies move as in a vacuum. Give the world a medium and bodies feel drag and a little buoyancy: a cube of feathers drifts down at about 4 m/s, a steel ball barely slows, and a helium balloon rises. Mark trigger bodies as water and bodies in them float, sink or right themselves. These calls aren't part of Babylon's plugin interface, so use the plugin object:

```ts
import { Density } from '@rapierphysicsplugin/client';

// Air, with a 3 m/s wind along x (also: createPhysicsPlugin(scene, { fluidMedium: ... }))
plugin.setFluidMedium({ density: Density.AIR, velocity: new Vector3(3, 0, 0) });

// Water: any trigger body; the surface is the top of its shape
const pool = new PhysicsAggregate(poolMesh, PhysicsShapeType.BOX, { mass: 0, isTrigger: true }, scene);
plugin.setFluidRegion(pool.body, { density: Density.WATER, velocity: current });

// Per body: a different drag coefficient, or no fluids at all
plugin.setFluidDrag(arrow.body, { dragCoefficient: 0.1 });
plugin.setFluidDrag(player.body, false);
```

How it works:
- **Drag** is ½ ρ C<sub>d</sub> A v², on the velocity relative to the fluid, so wind and currents carry bodies along. A is the silhouette facing the motion, and C<sub>d</sub> comes from the shape (sphere 0.47, box 1.05, cylinder 0.82, capsule 0.6, others 1.0). Drag is worked out over the whole step, so even very light, fast bodies slow down smoothly and never reverse. Spinning bodies slow down too.
- **Buoyancy** is ρ × submerged volume × g, acting at the centre of the submerged volume, so boats turn upright. The submerged volume is exact for boxes, spheres and closed triangle meshes, within 0.6% for capsules and cylinders, and sampled for convex hulls (within about 2%). Open meshes and heightfields only feel drag.
- **Damping** (`damping`, per second, default 2 in regions) stands in for the energy carried away by waves, so floating bodies settle instead of bobbing forever. It scales with the water displaced, so a sinking stone barely notices it. Set it to 0 for drag alone.
- **Regions** can overlap: each part of a body uses the densest region it touches. A region that moves (for example a kinematic tank) carries its water with it.
- **Networked mode:** the server simulates fluids. The client sends the medium, regions and per-body settings (`PhysicsServerOptions.fluidMedium` sets a default for every room).

Limits: the water surface is flat and horizontal (no waves); a region is treated as extending sideways as far as the bodies it touches (bodies poking out of a pool's side count as inside); no lift (wings, sails, a ball's curve); water isn't pushed aside by bodies. Cost: in air, about as much as Rapier's own step; bodies part-way into water cost about 1.5 µs (spheres) to 6.5 µs (capsules) each per step.

`applyForce` and `applyTorque` last one step, as in Babylon and Havok (before 1.0.21 they stayed on until the body was removed).

## Tests

```bash
npm test
```

Runs all tests via [Vitest](https://vitest.dev/) across all packages (shared serialization, client interpolation/reconciliation, server physics/rooms/integration).

## Demo Features

The demo starts by asking which engine to run: Rapier in the browser, Rapier on the server (networked), or Babylon's Havok for comparison. Every scene below runs on all three unless marked Rapier.

- **Joints on the main ground** — a ball-and-socket pendulum, a hinged arm with a velocity motor and axis friction (Motor button), and a ball on a spring
- **Constraint gallery** (Constraints button) — a labelled rig for every constraint type behind the main ground: ball and socket, a hinged door with ±60° stops, a slider that runs and turns on its rail, a prismatic lift on a position motor, a 2 m distance rod, a welded sign (lock), a spring free between 1 and 2 m, a 6-DOF puck that slides in a square and spins, and a sagging bridge of ball joints. Buttons turn the motors on and off, enable and disable every joint, let jointed bodies collide with each other (off by default, as in Havok), and kick everything (`packages/demo/src/scenes/constraint-gallery.ts`)
- **Air & water** (Rapier) — a tank of water where oak, ice, foam, pine and a rubber capsule float at their true depths, steel sinks and a tilted plank rights itself; a tethered helium balloon (distance constraint); a feathers-vs-steel drop; a Wind button for wind and a current (`packages/demo/src/scenes/fluids.ts`)
- **Character controller** (Rapier) — WASD, jump and autostep; networked, the server moves it and it pushes bodies
- **Spawn bodies** — add boxes, spheres, capsules, cylinders and cones (convex hulls, as mesh instances) from the panel; right-click removes one
- **Apply impulses** — click any dynamic body to launch it upward; Spin All twists every spawned body
- **Queries** — Shape Cast sweeps a sphere down through the scene and highlights what it hits
- **Collision events** — bodies flash when a collision starts; the overlay counts started and continued collisions
- **Networked** — the server steps Rapier at 60 Hz and sends changed state at 20 Hz; clients interpolate with Hermite splines, keep a rolling RTT and clock-offset estimate, and the Start button resets the shared simulation
- **Debug overlay** — FPS, tick, RTT, clock offset, body counts, interpolation stats, bandwidth; press I for Babylon's inspector

Each demo scene is its own file in `packages/demo/src/scenes/`, listed in `scenes/index.ts`. A scene says which engine modes it runs in, whether it is always on or has an on/off button, any buttons of its own, and what Reset does to it; `scene-manager.ts` does the rest. Spawning, clicking, Shape Cast and Spin All are in `src/tools/`.

### Hosting the demo

The demo is a static site; Rapier local and Havok run entirely in the browser.

```bash
yarn build                                    # build the packages the demo imports
yarn workspace @rapierphysicsplugin/demo build:site   # writes packages/demo/dist
npx wrangler pages deploy packages/demo/dist --project-name rapier-demo   # Cloudflare Pages
```

Any static host works the same way.

For **Rapier (networked)**, the start screen has a Server and Room field. They default to `ws://localhost:8080` and room `demo`. The last values used are remembered, and a link can fill them in: `https://your-demo.pages.dev/?server=wss://physics.example.com&room=demo`.

A page served over https can only connect to a `wss://` server; `ws://localhost` is the one exception. The physics server listens on plain `ws://`, so to share one, put it behind TLS, for example with a Cloudflare Tunnel or a reverse proxy. `npx @rapierphysicsplugin/server` starts one with the `demo` room (see [Running a physics server](#running-a-physics-server)). It has no authentication, so anyone with its URL can join and change the scene.

## Architecture

```
Server (60Hz physics, 20Hz broadcast)
  └─ WebSocket ──► Client
                     ├─ ClockSyncClient (RTT + offset estimation)
                     ├─ StateReconciler (feeds snapshots to interpolator)
                     ├─ Interpolator (Hermite spline + SLERP, 150ms render buffer)
                     └─ Render loop (60Hz) queries interpolator ──► BabylonJS meshes
```

The server is fully authoritative. Clients have no local physics simulation — they receive state snapshots and interpolate between them for smooth rendering.

## Usage Guide

See the [Usage Guide](https://github.com/mikemainguy/rapierphysicsplugin/blob/main/USAGE.md) for detailed documentation on all features, including bodies, shapes, constraints, motors, friction, collision events, queries, networking, differences from Havok, and known limitations.

## Reporting Issues

```bash
# Interactive — walks you through type, title, description, environment
npx @rapierphysicsplugin/cli

# Non-interactive — provide flags directly
npx @rapierphysicsplugin/cli --type bug --title "Crash on startup"
npx @rapierphysicsplugin/cli --type feature --title "Add X" --description "..." --no-open

# Standard npm way — opens GitHub issues page
npm bugs @rapierphysicsplugin/client
```

## Releasing

Pushing to `main` publishes nothing. The version in the root `package.json` decides what can be published, and both commands refuse a version that belongs to the other channel:

- **A preview, as often as you like:** set the version to a prerelease of the release to come (`1.0.25-next.0`, then `-next.1`, …) and run `yarn publish:next`. Ordinary installs are unaffected.
- **A stable release:** set the plain version (`1.0.25`), add `RELEASE_NOTES_X_Y_Z.md`, commit, tag `vX.Y.Z`, push `main` and the tag, and run `yarn publish:all`.
- **A fix to a stable release after `main` has moved on:** branch from its tag, fix, bump the patch version, tag, and run `yarn publish:all` from that branch.

Both commands copy the root version into every package, rebuild from nothing, and publish all packages together. Each package publishes only its `dist` folder, without tests.

## Release Notes

- [v1.0.25](https://github.com/mikemainguy/rapierphysicsplugin/blob/main/RELEASE_NOTES_1_0_25.md) — Soft limits: a six-DOF limit with a stiffness springs back beyond its range on any linear or angular axis, as in Havok (it was a hard limit)
- [v1.0.24](https://github.com/mikemainguy/rapierphysicsplugin/blob/main/RELEASE_NOTES_1_0_24.md) — Networked mode: collision filter masks reach the server, and triggers, materials, density and mass changed after a body is sent now do too (new `UPDATE_BODY` message)
- [v1.0.23](https://github.com/mikemainguy/rapierphysicsplugin/blob/main/RELEASE_NOTES_1_0_23.md) — Shape casts, proximity queries and raycasts answer as Havok does (signed distance, outward normals, just-added bodies found); local shape queries fixed; ids over 255 bytes refused; includes 1.0.22
- [v1.0.22](https://github.com/mikemainguy/rapierphysicsplugin/blob/main/RELEASE_NOTES_1_0_22.md) — Not published to npm; included in 1.0.23. `npx @rapierphysicsplugin/server`; ANIMATED bodies move at their velocity; angular damping defaults to 0.1 as in Havok and damping syncs to the server; room requests fail instead of hanging; demo server field and static build
- [v1.0.21](https://github.com/mikemainguy/rapierphysicsplugin/blob/main/RELEASE_NOTES_1_0_21.md) — Havok parity: mass and default density, collision events, friction/restitution combining, one-step forces, constraints (contacts off by default, motors need a max force); air and water; named densities; constraint gallery demo
- [v1.0.20](https://github.com/mikemainguy/rapierphysicsplugin/blob/main/RELEASE_NOTES_1_0_20.md) — Rapier 0.20 (faster stepping; new sleep, speed-cap and CCD defaults), Rapier contract test
- [v1.0.19](https://github.com/mikemainguy/rapierphysicsplugin/blob/main/RELEASE_NOTES_1_0_19.md) — Fix server crash from early queries, Havok-compatible shapes and raycasts (hit body/shape), working proximity queries, thin-instance fixes
- [v1.0.18](https://github.com/mikemainguy/rapierphysicsplugin/blob/main/RELEASE_NOTES_1_0_18.md) — Networked character controller with server-side pushing, injectable pino-compatible server logger, extrapolation fix
- [v1.0.16](https://github.com/mikemainguy/rapierphysicsplugin/blob/main/RELEASE_NOTES_1_0_16.md) — Character controller with WASD/jump/autostep, query pipeline fix for networked plugin, spring constraint demo
- [v1.0.15](https://github.com/mikemainguy/rapierphysicsplugin/blob/main/RELEASE_NOTES_1_0_15.md) — Pre-step transform sync, multi-hit raycast, activation control
- [v1.0.13](https://github.com/mikemainguy/rapierphysicsplugin/blob/main/RELEASE_NOTES_1_0_13.md) — Umbrella package, CLI bug/feature reporting tool, GitHub issue templates, bugs field on all packages
- [v1.0.12](https://github.com/mikemainguy/rapierphysicsplugin/blob/main/RELEASE_NOTES_1_0_12.md) — Joint axis friction, motor system overhaul, constraint update buffering, hinge motor demo
- [v1.0.11](https://github.com/mikemainguy/rapierphysicsplugin/blob/main/RELEASE_NOTES_1_0_11.md) — Fix heightfield nrows/ncols axis swap and column-major storage order
- [v1.0.10](https://github.com/mikemainguy/rapierphysicsplugin/blob/main/RELEASE_NOTES_1_0_10.md) — Cylinder, convex hull, heightfield, and container shapes; msgpackr typed array serialization fix
