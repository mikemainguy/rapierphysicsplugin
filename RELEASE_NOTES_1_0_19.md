# Release Notes — v1.0.19

This release fixes a server crash any connected client could trigger, makes shape, raycast and proximity queries return correct results, and builds shapes the way Babylon's Havok plugin does. Several fixes change behaviour; see **Upgrading** below.

## Upgrading: behaviour changes

- **Shapes now sit where Havok puts them.** Box `center`/`rotation`, sphere `center`, and capsule/cylinder `pointA`→`pointB` were ignored before (capsules and cylinders were always upright and centred on the body). Scenes that relied on the old placement, for example a capsule from `(0,0,0)` to `(0,2,0)` that used to sit 1 m lower, will see bodies move to the intended position.
- **Mesh and convex hull shapes include the mesh's scaling**, and `includeChildMeshes` is supported. A scaled mesh used to get an unscaled collider.
- **Explicit `heightFieldData` is read in Babylon's layout.** X and Z were swapped. Heightfields built from a ground mesh were already correct.
- **Bounding boxes use Havok's convention.** `getBoundingBox(shape)` is in the shape's own space; `getBodyBoundingBox(body)` returns local `minimum`/`maximum` with the body's world matrix, so world bounds are in `minimumWorld`/`maximumWorld`.
- **Shape proximity queries now report hits.** They never did before, on the server or locally.

## Server

- **A query sent before the simulation starts no longer breaks the room.** A point proximity query before the first physics step (or right after the last body was removed) crashed Rapier's WebAssembly and left that room's world permanently unusable. Point queries now avoid the unsafe Rapier call in those cases, and removed bodies are never reported.
- **Queries see bodies added this tick.** Point, shape-cast and shape-proximity queries also check bodies added since the last physics step.
- **Shape proximity works.** It used a zero-length shape cast, which Rapier never reports as a hit. It now finds nearby colliders and measures each exactly, returning distance (0 when overlapping), the closest point on the hit body, and a normal from the query shape toward it.
- **Character controllers stop at bodies added in the same tick** instead of passing through them.
- **A failing room tick stops only that room.** The error is logged (`room tick failed; simulation stopped`) instead of escaping a timer callback and possibly taking down the process.
- **`PhysicsServer.start()` rejects when the port is in use** instead of never resolving. New `port` getter (useful with `start(0)`).

## Client

- **Raycasts report what they hit**, as with Havok: `body`, `shape` and `bodyIndex` (thin instances) are set, so picking works. Also:
  - `hitDistance` is measured from the ray start (it was measured from the world origin).
  - Multiple results are sorted nearest first; an empty array gets one result per hit.
  - `ignoreBody` is honoured.
  - Mesh hits report the Babylon `triangleIndex`.
- **Local proximity queries** no longer crash on an empty world or right after the last body is removed, and shape proximity reports hits.
- **Containers** no longer change the child shapes added to them. A child reused in several slots, or also used on its own, stays where it belongs; a child's own offset is combined with its slot.
- **Debug geometry** (`getBodyGeometry`, used by the physics viewer) is drawn where shapes collide and no longer shifts stored mesh data on each call.
- **Thin instances:**
  - Disposing a thin-instanced body no longer throws, and `body.numInstances` works.
  - Instances added later keep the body's motion type (they were always dynamic).
  - Every instance gets the shape's offset, material, density, trigger flag and filters; mesh and heightfield shapes get instance colliders (they got none).
- **Networked mode builds shapes with the same code as local mode**, so the server's colliders match. Shapes with an offset are sent as a one-child container; no protocol change.

## Known limitations

- Collision filter masks use 16 bits each in Rapier; bits 16–31 are ignored without a warning.
- Container child `scale` is ignored, and nested containers are skipped.

## Tests

- 907 tests (up from 786). Shapes, raycasts and proximity queries are now tested against real Rapier and a headless Babylon scene, compared with Babylon's Havok plugin, in place of mocked tests that passed while these features were broken. New server suites cover every client message over real sockets, queries before and after physics steps, and the simulation loop.
