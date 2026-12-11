# Release Notes — v1.0.22

> **Not published to npm.** This version was tagged but never published. Everything here reaches npm in [1.0.23](https://github.com/mikemainguy/rapierphysicsplugin/blob/main/RELEASE_NOTES_1_0_23.md).

This release adds a server you can start with one `npx` command, makes ANIMATED bodies and damping behave as they do in Babylon's Havok plugin, and stops room requests from hanging when the server refuses them. The demo can now be hosted as a static site and pointed at any server.

One fix changes how existing scenes behave. Read **Upgrading** before you update.

## Upgrading: behaviour changes

These apply to the local plugin, the networked client and the server alike. Update clients and server together: damping travels in a new message field and a new input.

- **Bodies start with angular damping 0.1 (Havok's), not 0.** A spinning body now loses about 10% of its spin each second: 4 rad/s becomes 2.2 after 6 s, as on Havok. Before, it span forever. Call `body.setAngularDamping(0)`, or set `angularDamping: 0` in a server body descriptor, to keep the old behaviour. Linear damping still defaults to 0.
- **A velocity set on an ANIMATED body moves it.** `setLinearVelocity` and `setAngularVelocity` on an ANIMATED body used to be ignored. If your code set one and relied on nothing happening, the body will now move.
- **Velocity carries across motion-type changes.** A moving DYNAMIC body made ANIMATED keeps moving at the same velocity, and the reverse; before, it stopped. Making a body STATIC drops its velocity.
- **Importing `@rapierphysicsplugin/server` never starts a server.** It used to start one on port 8080 when the importing program's file was named `index.js` or `index.ts`. To run a server, use the command below, or `node node_modules/@rapierphysicsplugin/server/dist/bin.js` in place of `dist/index.js`.

## New

### Run a server with one command

```sh
npx @rapierphysicsplugin/server --port 8080 --room demo
```

- `--port`/`-p` (or `PORT`), `--room`/`-r` (repeatable; rooms to create at start), `--log-level`/`-l` (or `LOG_LEVEL`), `--backend`/`-b` (or `PHYSICS_BACKEND`), `--help`, `--version`.
- It says clearly when the port is already in use, and stops cleanly on Ctrl-C.
- Installed in a project, the command is `rapierphysicsplugin-server`.

### ANIMATED bodies move at their velocity

```ts
platform.setLinearVelocity(new Vector3(0, 1, 0));   // a lift rising at 1 m/s
platform.setAngularVelocity(new Vector3(0, 2, 0));  // turning at 2 rad/s
platform.setLinearVelocity(Vector3.Zero());         // stop
```

- The body keeps that velocity until you change it, pushes dynamic bodies out of its way, and is unaffected by gravity, damping, impulses and collisions, as in Havok. Positions match Havok step for step.
- `getLinearVelocity` and `getAngularVelocity` return the velocity you set.
- In networked mode the server moves the body. On the server, `setVelocity` and `setAngularVelocity` inputs and `PhysicsWorld.setBodyVelocity` work on kinematic bodies the same way.
- **Where we deliberately differ from Havok:** `setTargetTransform` moves the body to the target over the next step and leaves it there. Havok leaves the body with the velocity it used to get there, so it flies on unless you call it every frame.

### Damping reaches the server

- In networked mode, `setLinearDamping` and `setAngularDamping` now take effect on the server, whether called before or after the body is created. Before, the server ignored them.
- Server API: `linearDamping` and `angularDamping` on `BodyDescriptor`, a `setDamping` input, and `PhysicsWorld.setBodyDamping(id, linear?, angular?)`.
- Rapier and Havok apply damping with slightly different formulas. They agree closely at small values (from a speed of 4, damping 0.5 for one second: 2.43 against Havok's 2.42) and Rapier slows a little less at large ones (damping 2: 0.56 against 0.52).

### Demo: pick a server, host it anywhere

- The start screen has fields for the physics server URL and room. They can also be given as `?server=` and `?room=` in the address, and are remembered.
- It warns before connecting when the address can't work, for example a `ws://` server from an `https://` page.
- `yarn workspace @rapierphysicsplugin/demo build:site` builds a static site (see "Hosting the demo" in the README).

## Fixes

- **Joining or creating a room no longer hangs when the server refuses.** A join to a room that doesn't exist, or a create for one that does, used to wait forever. The promise now rejects with the server's reason, and also when the connection closes or you disconnect before the answer arrives. `NetworkedRapierPlugin.createAsync` disconnects and rethrows.
- **Importing the server library from `index.js` started a server** (see Upgrading).

## Testing

- 1012 tests (was 955). New real-engine suites cover ANIMATED velocity and damping on the client, the server, and a real client talking to a real server; room requests against a real server; and `createPhysicsPlugin`.
- A smoke test of what gets published checks, for each package, that versions agree, that the files to be published include the entry points, that the built entry loads in plain Node with the expected exports, and that both commands run.
