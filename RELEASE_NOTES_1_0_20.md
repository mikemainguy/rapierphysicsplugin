# Release Notes — v1.0.20

This release upgrades Rapier from 0.19.3 to 0.20.0 (Rapier's Rust engine 0.35). There are no API changes in this plugin, but the engine's simulation defaults changed, so physics will feel slightly different; see **Upgrading** below.

## Upgrading: behaviour changes

All of these come from Rapier itself and apply on both the client and the server:

- **Bodies fall asleep sooner**: after about 0.5 s at rest, with a lower velocity threshold.
- **Speed limits**: linear velocity is capped at 400 m/s, and rotation at about 45° per substep (roughly 7 turns per second at 60 Hz). Very fast spinners will be slowed.
- **Continuous collision detection is always on for fast bodies hitting fixed colliders**, so fast bodies no longer tunnel through static geometry even without CCD enabled.
- **Restitution is applied at the end of the step**, and contacts are predicted 0.02 m ahead, so bounces and resting contacts can differ slightly.
- **Collision groups are filtered in the broad phase**, and colliders on the same body never generate contact pairs.

The client and the server must run the same Rapier version; upgrade both together.

## Performance

Stepping is faster on 0.20: in a benchmark of falling boxes, a step took 0.05 ms with 500 bodies (was 0.26 ms) and 0.52 ms with 2,000 bodies (was 1.17 ms). Raycasts are unchanged. The Rapier WebAssembly bundle is larger: about 1.06 MB gzipped, up from 0.81 MB.

## Why not Rapier 0.21

Rapier 0.21 reports triangle 0 for every ray hit on a mesh, which would break `triangleIndex` in raycast results. We will move to it once that is fixed upstream.

## Tests

- 913 tests (up from 907). A new contract test checks the Rapier behaviours this plugin depends on, so a future Rapier upgrade that changes one fails with a clear message: both WASM builds load, mesh ray hits report triangle indices, area queries are safe on empty worlds, `contactShape` distances and normals, and changing a collider's position on its body.
