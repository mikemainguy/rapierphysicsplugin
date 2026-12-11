# Release Notes — v1.0.23

This release makes shape casts, proximity queries and raycasts answer as Babylon's Havok plugin does, and fixes local shape queries that found nothing. Each result was measured against real Havok, and the tests check those numbers on real Rapier.

**On npm this release follows 1.0.21.** Version 1.0.22 was tagged but never published, so 1.0.23 includes everything in the [1.0.22 notes](https://github.com/mikemainguy/rapierphysicsplugin/blob/main/RELEASE_NOTES_1_0_22.md) as well: the `npx` server, ANIMATED velocities, Havok's default angular damping and room requests that fail instead of hanging. Read the **Upgrading** section there too.

Some fixes change what queries return. Read **Upgrading** before you update.

## Upgrading: behaviour changes

Update clients and server together: networked queries are answered by the server, so their results follow the server's version.

- **Overlap gives a negative distance.** `shapeProximity`, `pointProximity` and their `Async` forms used to report 0 for anything overlapping. A ball overlapping a box by 0.3 now reports −0.3. Code that tests `distance === 0` for contact should test `distance <= 0`.
- **A point inside a body is always a hit.** It gets the nearest surface point, the outward normal and a negative distance, whatever `maxDistance` is.
- **`shapeProximityAsync`'s normal is the body's outward normal.** It used to point from the query shape toward the body, the opposite way.
- **`pointProximity`'s normal is the body's outward normal, locally and on the server.** The two used to point opposite ways.
- **Babylon-API queries find triggers only with `shouldHitTriggers: true`.** The `Async` queries still find them.
- **`inputResult` is in the query shape's own space.** Its point and normal no longer change when you move or turn the query shape.
- **In networked mode, a mesh name over 255 bytes throws when its body is created.** The mesh's name is the body's id, and an id that long used to produce corrupt messages. The server refuses a body with a longer id and returns an error. The limit counts UTF-8 bytes.
- **`axisToFrame` and `createJointData` are gone from `@rapierphysicsplugin/shared`.** The plugin stopped using them in 1.0.21; `ManagedJoint` replaces them.
- **The packages contain only their built files.** `src` is no longer published, and neither are modules left over from files deleted long ago. Import from the package name (`@rapierphysicsplugin/client`), not from a path inside it.

## Fixes

### Local shape queries hit

- `shapeCast` and `shapeProximity` on the local plugin found nothing, because they read the query shape's size from the wrong place. They now work for boxes, spheres, capsules, cylinders and convex hulls.
- A query shape with its own offset, such as a sphere with a `center`, keeps that offset.

### Bodies you have just added are found

Rapier's world learns of new colliders only when it steps. A raycast, shape cast or proximity query at a body created in the same frame, or before the first step, used to miss it. All of them now find it straight away, as Havok does. This already worked for the server's shape queries; it now also works for raycasts and for every query on the local plugin.

### Server shape casts at new bodies

A server `shapeCast` that hit a body added since the last step returned the query shape's point and normal in place of the body's. It now returns the body's.

### Long ids no longer corrupt messages

Binary messages carry a string's length in one byte. A body id or hash over 255 bytes wrapped that byte, and everything after it in the message was misread. Every encoder now refuses one with an error that names the size and the limit (see Upgrading).

### A warning for filter masks Rapier can't honour

Rapier has 16 collision groups where Babylon and Havok have 32, so bits 16–31 of a filter mask have always been ignored, silently. A shape whose only group was above 15 collided with nothing and fell through the floor. The plugin now logs one console warning the first time a shape mask or a raycast mask relies on such a bit, naming the mask. Pass `filterMaskWarning: false` to turn it off. Masks within bits 0–15 match Havok, and masks with every high bit set (`0xFFFFFFFF`, `~(1 << 3)`) are unaffected.

### Smaller packages

Each package used to ship its TypeScript sources, its compiled tests, and build output left behind by source files that no longer exist. Now only the current build is published:

| Package | Files before | Files now |
|---|---|---|
| `@rapierphysicsplugin/client` | 417 | 126 |
| `@rapierphysicsplugin/server` | 237 | 86 |
| `@rapierphysicsplugin/shared` | 144 | 94 |
| `@rapierphysicsplugin/cli` | 31 | 21 |

Both publish commands now rebuild from nothing, so leftovers cannot be published again.

### Building from a fresh clone

`yarn build` failed on a fresh clone since 1.0.22, because the client was built before the server its tests use. The build now orders them correctly.

## What the results mean

Shape casts and both proximity queries now report the same things as Havok. "Queries" in `USAGE.md` has the full description.

- `hitResult` is the body that was found: a world-space point on it, and its surface normal there, pointing out of the body.
- `inputResult` is your query shape: the point on it and its normal there, pointing at the body, both in the shape's own space.
- `hitDistance` is the gap between the two, negative on overlap.

Reference numbers, the same on Havok and here: for a 2 m cube at the origin, a ball of radius 0.5 at (3, 0, 0) is 1.5 away, and a cast of that ball from (5, 0, 0) to the origin hits at fraction 0.7.

**Where we still differ from Havok:**

- A cast that starts already overlapping reports a different point on the query shape.
- Where two parallel faces meet, any point on the shared area is a correct answer, and the two engines may pick different ones.
- Rapier's cast contact points are accurate to a few millimetres.

## For people embedding the server or the shared package

- Queries and shape building exist once, in `@rapierphysicsplugin/shared` (`queryShapeCast`, `queryShapeProximity`, `queryPointProximity`, `colliderDescFromDescriptor`), and the client and server both use them.
- New in shared: `MAX_ID_BYTES` and `assertIdLength(id)`.
- `Room.relayMeshBinary`, `relayGeometryDef`, `relayMeshRef`, `relayMaterialDef` and `relayTextureDef` are replaced by one method, `Room.relayAsset(senderId, data)`, which takes any of those messages. What is relayed, stored and replayed to late joiners is unchanged.
- New in shared: `stepSimulation` and `drainCollisionPairs` (the step order and the collision-event rules, now one implementation for the client and the server), and the vector and quaternion helpers `multiplyQuat`, `normalizeQuat`, `lerpVec3`, `slerpQuat` and `quatFromBasis` beside the existing `rotate` and `rotateInverse`.
- The wire format is unchanged. The geometry, mesh-reference, texture and material codecs were rewritten on one shared reader and writer, and a test pins the exact bytes and content hashes to those of 1.0.22.

## Testing

- 1130 tests (was 1012). New real-engine suites cover local and server queries against Havok's numbers, raycasts at just-added bodies, and the id limit against a real server.
- Thin instances with rotated matrices, the collision-event sequence for a pair, the server's asset relay for every message kind, and the shared maths (against Babylon's own classes) now have tests of their own.
- The exact bytes of every asset message are recorded, so the wire format cannot change by accident.
- The mock-based client suites share one set of fixtures.
- The package smoke test now also checks that only the build is published, that no published module is left over from a deleted source file, and that published files import only published files.
