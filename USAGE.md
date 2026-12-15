# Usage Guide

This plugin is a drop-in replacement for the Babylon.js HavokPlugin. It implements the same `IPhysicsEnginePluginV2` interface, so standard Babylon.js physics code works without changes. This guide covers how to use each feature and calls out important differences from Havok.

## Table of Contents

- [Getting Started](#getting-started)
- [Bodies](#bodies)
- [Shapes](#shapes)
- [Constraints (Joints)](#constraints-joints)
- [Motors](#motors)
- [Axis Friction](#axis-friction)
- [Collision Events](#collision-events)
- [Queries](#queries)
- [Networking](#networking)
- [Differences from Havok](#differences-from-havok)
- [Known Gaps and Limitations](#known-gaps-and-limitations)

---

## Getting Started

### Standalone (Local Physics)

```ts
import { Engine, Scene, Vector3 } from '@babylonjs/core';
import { RapierPlugin } from '@rapierphysicsplugin/client';
import { loadRapier, detectSIMDSupport, ComputeBackend } from '@rapierphysicsplugin/shared';

const backend = detectSIMDSupport() ? ComputeBackend.WASM_SIMD : ComputeBackend.WASM_COMPAT;
const RAPIER = await loadRapier({ backend });

const plugin = new RapierPlugin(RAPIER, new Vector3(0, -9.81, 0));
scene.enablePhysics(new Vector3(0, -9.81, 0), plugin);
```

### Networked (Server-Authoritative)

```ts
import { NetworkedRapierPlugin } from '@rapierphysicsplugin/client';
import { loadRapier, detectSIMDSupport, ComputeBackend } from '@rapierphysicsplugin/shared';

const RAPIER = await loadRapier({ backend });
const { plugin, snapshot } = await NetworkedRapierPlugin.createAsync(
  RAPIER,
  new Vector3(0, -9.81, 0),
  { serverUrl: 'ws://localhost:8080', roomId: 'my-room' },
  scene,
);
```

In networked mode, the server runs the authoritative simulation. Clients send inputs (forces, impulses) and receive interpolated state. All the same Babylon.js APIs work — the plugin transparently forwards operations to the server.

---

## Bodies

Create bodies with standard Babylon.js `PhysicsAggregate`:

```ts
import { MeshBuilder, PhysicsAggregate, PhysicsShapeType } from '@babylonjs/core';

const box = MeshBuilder.CreateBox('box', { size: 1 }, scene);
box.position.set(0, 5, 0);
const agg = new PhysicsAggregate(box, PhysicsShapeType.BOX, {
  mass: 1,        // 0 = static (immovable)
  friction: 0.5,
  restitution: 0.3,
}, scene);
```

In networked mode a body's id is its mesh's name, or a random id if the mesh has none. An id can be at most 255 bytes as UTF-8: creating a body whose mesh name is longer throws, and the server refuses a body with a longer id.

### Motion Types

| Type | Babylon Enum | Behavior |
|------|-------------|----------|
| Dynamic | `PhysicsMotionType.DYNAMIC` | Full physics simulation |
| Static | `PhysicsMotionType.STATIC` | Immovable (mass = 0) |
| Kinematic | `PhysicsMotionType.ANIMATED` | Moved by you, not by forces: it follows its node, a target, or a velocity you set, and pushes dynamic bodies out of its way |

**Moving an ANIMATED body.** As in Havok, an ANIMATED body given a velocity keeps moving at it, unaffected by gravity, damping, impulses or collisions, until you change it:

```ts
platform.setLinearVelocity(new Vector3(0, 1, 0));   // a lift rising at 1 m/s
platform.setAngularVelocity(new Vector3(0, 2, 0));  // turning at 2 rad/s
platform.setLinearVelocity(Vector3.Zero());         // stop
```

A body keeps its velocity when it changes between DYNAMIC and ANIMATED, and loses it when made STATIC. `setTargetTransform` moves the body to the target over the next step and leaves it there. (Havok leaves it with the velocity it used to get there, so it keeps flying on unless you call it every frame.) In networked mode the server moves the body.

### Forces and Impulses

```ts
const body = agg.body;

// Impulse at a point (instantaneous)
body.applyImpulse(new Vector3(0, 10, 0), mesh.position);

// Force at a point (continuous, apply each frame)
body.applyForce(new Vector3(0, 50, 0), mesh.position);

// Torque (rotational force)
plugin.applyTorque(body, new Vector3(0, 10, 0));

// Angular impulse
body.applyAngularImpulse(new Vector3(0, 5, 0));

// Direct velocity
body.setLinearVelocity(new Vector3(5, 0, 0));
body.setAngularVelocity(new Vector3(0, 3, 0));
```

### Body Properties

```ts
// Damping, per second: how fast motion dies away on its own
plugin.setLinearDamping(body, 0.1);   // default 0
plugin.setAngularDamping(body, 0);    // default 0.1, as in Havok; 0 lets a body spin forever

// Gravity factor (0 = no gravity, 2 = double gravity)
plugin.setGravityFactor(body, 0.5);

// Mass properties
plugin.setMassProperties(body, {
  mass: 5,
  centerOfMass: new Vector3(0, 0, 0),
  inertia: new Vector3(1, 1, 1),
  inertiaOrientation: new Quaternion(0, 0, 0, 1),
});
```

Every body starts with angular damping 0.1, as in Babylon's Havok plugin, so a spinning body loses about 10% of its spin each second. Damping follows the body to the server in networked mode, whether set before or after the body is created. Rapier and Havok apply damping with slightly different formulas: they agree closely for small values (0.5 for one second: 2.43 against Havok's 2.42 from a speed of 4), and Rapier slows a little less at large ones.

### Body Ownership (Networked Only)

Bodies persist in the room after a client disconnects by default. To auto-remove a body when its creator disconnects:

```ts
mesh.metadata = { owned: true };
new PhysicsAggregate(mesh, PhysicsShapeType.BOX, { mass: 1 }, scene);
```

### CCD (Continuous Collision Detection)

CCD is automatically enabled on all dynamic bodies. This prevents fast-moving objects from tunneling through thin surfaces. This is not configurable per-body.

---

## Shapes

All 8 Babylon.js shape types are supported:

| Shape | Type Enum | Notes |
|-------|-----------|-------|
| Box | `PhysicsShapeType.BOX` | Pass `extents` as full size (Babylon convention) |
| Sphere | `PhysicsShapeType.SPHERE` | |
| Capsule | `PhysicsShapeType.CAPSULE` | Defined by `pointA`, `pointB`, `radius` |
| Cylinder | `PhysicsShapeType.CYLINDER` | Defined by `pointA`, `pointB`, `radius` |
| Mesh | `PhysicsShapeType.MESH` | Trimesh — use for static geometry only |
| Convex Hull | `PhysicsShapeType.CONVEX_HULL` | Built from mesh vertices |
| Heightfield | `PhysicsShapeType.HEIGHTFIELD` | Terrain, supports `GroundMesh` auto-extraction |
| Container | `PhysicsShapeType.CONTAINER` | Compound shape with child shapes |

### Heightfield from GroundMesh

```ts
const ground = MeshBuilder.CreateGround('ground', { width: 20, height: 20, subdivisions: 32 }, scene);
new PhysicsAggregate(ground, PhysicsShapeType.HEIGHTFIELD, {
  mass: 0,
  friction: 0.8,
  groundMesh: ground,
} as any, scene);
```

### Shape Materials and Filtering

```ts
// Friction and restitution
plugin.setMaterial(shape, { friction: 0.5, restitution: 0.3 });

// Collision filtering (bitmask-based)
plugin.setShapeFilterMembershipMask(shape, 0x0001);  // What group this shape belongs to
plugin.setShapeFilterCollideMask(shape, 0x0002);      // What groups this shape collides with
```

**Use bits 0–15.** Rapier has 16 collision groups where Babylon and Havok have 32, so only the low 16 bits of a mask are used. Within those, filtering matches Havok, for shapes and for raycast `membership` and `collideWith`. A mask that relies on a higher bit is not honoured: a shape whose only group is 20 collides with nothing and falls through the floor, and a ray looking for group 20 finds nothing. The plugin logs one console warning the first time it sees such a mask; pass `filterMaskWarning: false` to `createPhysicsPlugin` or `RapierPlugin` to turn it off. Masks with every high bit set, such as `0xFFFFFFFF` or `~(1 << 3)`, are fine and don't warn.

In networked mode masks, `isTrigger`, the material, density and mass properties go to the server, which simulates with them. That holds whether they are set as the body is made or changed later, from any client. Other clients' copies of the body take the masks, trigger flag and material. They belong to the body's shape; a container's parts all take the container's. A server older than 1.0.24 ignores the masks and any later change.

### Triggers (Sensor Shapes)

```ts
plugin.setTrigger(shape, true);
// Trigger shapes detect overlap but don't produce contact forces
```

---

## Constraints (Joints)

Constraints behave as they do in Babylon's Havok plugin: same axes, same frame, same defaults. Each rig in `constraints-real.test.ts` is checked against numbers measured with real Havok.

### Supported Constraint Types

| Type | Class | What it allows (as in Havok) |
|------|-------|-------------|
| Ball and Socket | `BallAndSocketConstraint` | Free rotation about the pivot |
| Hinge | `HingeConstraint` | Rotation about the axis |
| Slider | `SliderConstraint` | Sliding along the axis **and** turning about it |
| Prismatic | `PrismaticConstraint` | Sliding along the axis only |
| Distance | `DistanceConstraint` | A rigid rod: the pivots stay exactly this far apart, neither closer nor further |
| Lock | `LockConstraint` | Nothing: a rigid weld |
| 6-DOF | `Physics6DoFConstraint` | Per axis: limits `(0, 0)` lock it, other limits limit it (softly, with a `stiffness`), axes not listed are free |
| Spring | `SpringConstraint` | Free between `minDistance` and `maxDistance`, a spring outside them |

The joint frame follows Babylon: X is `axisA`/`axisB`, Y is `perpAxisA`/`perpAxisB` (by default a vector normal to the axis, picked the same way Babylon picks it). `ANGULAR_X` is rotation about the axis and `LINEAR_X` is sliding along it.

### Creating a Constraint

```ts
import { HingeConstraint, PhysicsConstraintAxis, PhysicsConstraintAxisLimitMode, PhysicsConstraintMotorType } from '@babylonjs/core';

const hinge = new HingeConstraint(
  new Vector3(0, 1, 0),    // pivot on body A
  new Vector3(-1, 0, 0),   // pivot on body B
  new Vector3(0, 1, 0),    // hinge axis on A
  new Vector3(0, 1, 0),    // hinge axis on B
  scene,
);
bodyA.addConstraint(bodyB, hinge);
```

### Contacts Between Jointed Bodies

As in Havok, two bodies joined by a constraint **do not collide with each other** unless the constraint was created with `collision: true`, which Babylon accepts in `Physics6DoFConstraint`'s parameters and in `new PhysicsConstraint(type, { ..., collision: true }, scene)`. Before 1.0.21 this plugin let them collide by default. Either way you can change it later:

```ts
plugin.setCollisionsEnabled(constraint, true);
```

### Axis Limits

```ts
// Limit rotation range (radians)
plugin.setAxisMode(hinge, PhysicsConstraintAxis.ANGULAR_X, PhysicsConstraintAxisLimitMode.LIMITED);
plugin.setAxisMinLimit(hinge, PhysicsConstraintAxis.ANGULAR_X, -Math.PI / 4);
plugin.setAxisMaxLimit(hinge, PhysicsConstraintAxis.ANGULAR_X, Math.PI / 4);
```

Any axis of any constraint can be changed at runtime. Changing an axis between free, limited and locked rebuilds the joint (the bodies keep their motion and every other setting).

### Springs

`SpringConstraint(pivotA, pivotB, axisA, axisB, minDistance, maxDistance, stiffness, damping, scene)` pulls with `stiffness` newtons per metre beyond `maxDistance` and pushes back inside `minDistance`; between the two the bodies move freely. A `Physics6DoFConstraint` limit on `LINEAR_DISTANCE` with `stiffness` and `damping` does the same. Havok's damping is about 14.5 times stronger than its number suggests, so this plugin scales `damping` the same way and a spring settles as it does under Havok.

### Soft Limits

A `Physics6DoFConstraint` limit with a `stiffness` is soft, on any linear or angular axis: the axis moves freely between `minLimit` and `maxLimit` and is pulled back by a spring beyond them. As in Havok, both numbers are plain SI: `stiffness` in N/m (linear) or N·m/rad (angular), `damping` in N·s/m or N·m·s/rad. Unlike the distance spring, there's no 14.5× damping scale.

```ts
// A grip that holds a body as it was attached, but gives a little: free within ±0.05 rad, a spring beyond.
new Physics6DoFConstraint({ pivotA, pivotB, axisA, axisB, perpAxisA, perpAxisB }, [
  { axis: PhysicsConstraintAxis.LINEAR_X, minLimit: 0, maxLimit: 0 },
  { axis: PhysicsConstraintAxis.LINEAR_Y, minLimit: 0, maxLimit: 0 },
  { axis: PhysicsConstraintAxis.LINEAR_Z, minLimit: 0, maxLimit: 0 },
  { axis: PhysicsConstraintAxis.ANGULAR_X, minLimit: -0.05, maxLimit: 0.05, stiffness: 2, damping: 0.1 },
  { axis: PhysicsConstraintAxis.ANGULAR_Y, minLimit: -0.05, maxLimit: 0.05, stiffness: 2, damping: 0.1 },
  { axis: PhysicsConstraintAxis.ANGULAR_Z, minLimit: -0.05, maxLimit: 0.05, stiffness: 2, damping: 0.1 },
], scene);
```

A limit of `(0, 0)` stays locked even with a stiffness, as it does in Havok. To spring around a single angle, give it a small range. Inside the range, the axis's own motor or friction works as usual. Beyond it, the spring takes over. Before 1.0.25 these limits were hard.

### Enable/Disable

```ts
plugin.setEnabled(constraint, false);  // remove the joint; the bodies move freely
plugin.setEnabled(constraint, true);   // rebuild it with the same settings
```

---

## Motors

Motors drive one axis of a constraint toward a target speed or position: an angular axis (hinge, slider, 6-DOF) or a linear one (slider, prismatic, 6-DOF).

### Motor Types

| Type | Enum | Behavior |
|------|------|----------|
| None | `PhysicsConstraintMotorType.NONE` | No drive; the axis's friction, if any, brakes it |
| Velocity | `PhysicsConstraintMotorType.VELOCITY` | Drives toward a target angular/linear speed |
| Position | `PhysicsConstraintMotorType.POSITION` | Drives toward a target angle/offset |

**A motor needs a max force.** As in Havok, a motor with no `setAxisMotorMaxForce` does nothing. The max force is the most force (N) or torque (N·m) the motor applies, so it sets how fast it gets up to speed.

### Velocity Motor

```ts
plugin.setAxisMotorType(hinge, PhysicsConstraintAxis.ANGULAR_X, PhysicsConstraintMotorType.VELOCITY);
plugin.setAxisMotorTarget(hinge, PhysicsConstraintAxis.ANGULAR_X, 3);     // 3 rad/s
plugin.setAxisMotorMaxForce(hinge, PhysicsConstraintAxis.ANGULAR_X, 500); // at most 500 N·m
```

### Position Motor

```ts
plugin.setAxisMotorType(hinge, PhysicsConstraintAxis.ANGULAR_X, PhysicsConstraintMotorType.POSITION);
plugin.setAxisMotorTarget(hinge, PhysicsConstraintAxis.ANGULAR_X, Math.PI / 2); // target angle
plugin.setAxisMotorMaxForce(hinge, PhysicsConstraintAxis.ANGULAR_X, 500);
```

A position motor is a stiff, well-damped servo: it reaches its target in well under a second without overshoot, as fast as its max force allows.

### Stopping a Motor

```ts
plugin.setAxisMotorType(hinge, PhysicsConstraintAxis.ANGULAR_X, PhysicsConstraintMotorType.NONE);
```

The axis then coasts, or is braked by its friction if it has any.

### Difference from Havok

- **Turning a motor off.** Havok keeps the axis spinning and ignores its friction after a motor has been on; here the friction takes over, as you would expect.
- **Position motors on angular axes.** Havok's do nothing; here they turn the joint to the target angle.

---

## Axis Friction

Axis friction is a brake on one axis of a constraint: it resists motion with up to `friction` newtons (linear) or newton-metres (angular), as in Havok. It acts whenever the axis has no motor.

```ts
plugin.setAxisFriction(hinge, PhysicsConstraintAxis.ANGULAR_X, 2);   // up to 2 N·m
plugin.setAxisFriction(slider, PhysicsConstraintAxis.LINEAR_X, 30);  // up to 30 N
```

Since friction is a force, how fast it stops a joint depends on what it moves: 1 N·m stops a 1 kg, 1 m cube spinning at 3 rad/s in half a second.

### Typical Pattern: Motor with Friction

```ts
plugin.setAxisMotorType(hinge, axis, PhysicsConstraintMotorType.VELOCITY);
plugin.setAxisMotorTarget(hinge, axis, 3);       // spin at 3 rad/s
plugin.setAxisMotorMaxForce(hinge, axis, 500);
plugin.setAxisFriction(hinge, axis, 20);         // brake for when the motor is off

// Later, turn off the motor: friction brings the joint to a stop
plugin.setAxisMotorType(hinge, axis, PhysicsConstraintMotorType.NONE);
```

### How It Works

Rapier has no joint friction, so the plugin uses a motor that targets zero speed with the friction as its max force. Joint springs and rods are applied the same way, by a motor set before each step.

---

## Collision Events

### Per-Body Callbacks

```ts
import { PhysicsEventType } from '@babylonjs/core';

body.setCollisionCallbackEnabled(true);
body.getCollisionObservable().add((event) => {
  if (event.type === PhysicsEventType.COLLISION_STARTED) {
    console.log('Contact!', event.point, event.normal, event.impulse);
  }
});

// Collision ended
body.setCollisionEndedCallbackEnabled(true);
body.getCollisionEndedObservable().add((event) => {
  console.log('Separated from', event.collidedAgainst);
});
```

### Global Observables

```ts
plugin.onCollisionObservable.add((event) => { /* all collisions */ });
plugin.onCollisionEndedObservable.add((event) => { /* all separations */ });
plugin.onTriggerCollisionObservable.add((event) => { /* trigger overlaps */ });
```

### Event Types

| Type | When |
|------|------|
| `COLLISION_STARTED` | First frame of contact (includes point, normal, impulse) |
| `COLLISION_CONTINUED` | Each frame while bodies remain in contact |
| `COLLISION_FINISHED` | Contact ends |
| `TRIGGER_ENTERED` | Body enters a sensor/trigger volume |
| `TRIGGER_EXITED` | Body exits a sensor/trigger volume |

### Difference from Havok

- `COLLISION_CONTINUED` is synthesized by tracking active pairs between Rapier events, since Rapier only reports start/stop. The behavior matches Havok's from the application's perspective.
- In networked mode, collision events come from the server. The server detects collisions and broadcasts them; the client maps body IDs to local `PhysicsBody` objects and fires the standard Babylon.js observables.

---

## Queries

### Raycast

```ts
import { PhysicsRaycastResult, Vector3 } from '@babylonjs/core';

const result = new PhysicsRaycastResult();
plugin.raycast(
  new Vector3(0, 10, 0),  // from
  new Vector3(0, -10, 0), // to
  result,
  { shouldHitTriggers: false },
);

if (result.hasHit) {
  console.log(result.hitPointWorld, result.hitNormalWorld, result.hitDistance);
}
```

### Shape Cast (Sweep)

Sweeps a shape along a path and returns the first hit:

```ts
import { ShapeCastResult } from '@babylonjs/core/Physics/shapeCastResult';

const inputResult = new ShapeCastResult();
const hitResult = new ShapeCastResult();

plugin.shapeCast(
  {
    shape: myShape,              // PhysicsShape (box, sphere, capsule, cylinder, convex hull)
    startPosition: new Vector3(0, 10, 0),
    endPosition: new Vector3(0, -10, 0),
    rotation: Quaternion.Identity(),
    shouldHitTriggers: false,
  },
  inputResult,
  hitResult,
);

if (hitResult.hasHit) {
  console.log(hitResult.hitFraction, hitResult.hitPoint, hitResult.hitNormal);
}
```

### Shape Proximity

Finds the closest surface point to a shape within a max distance:

```ts
import { ProximityCastResult } from '@babylonjs/core/Physics/proximityCastResult';

const inputResult = new ProximityCastResult();
const hitResult = new ProximityCastResult();

plugin.shapeProximity(
  { shape: myShape, position: pos, rotation: rot, maxDistance: 5.0 },
  inputResult,
  hitResult,
);
```

### Point Proximity

Finds the closest surface point to a world-space point:

```ts
const result = new ProximityCastResult();
plugin.pointProximity(
  { position: new Vector3(0, 5, 0), maxDistance: 10.0 },
  result,
);
```

### What the results mean

Shape casts and both proximity queries report as Babylon's Havok plugin does:

- **`hitResult`** describes the body that was found: `hitPoint` is the point on it in world space, and `hitNormal` is its surface normal there, pointing out of the body. `body`, `shape` and `bodyIndex` (thin instances) say which body.
- **`inputResult`** describes your query shape: `hitPoint` is the point on it and `hitNormal` its normal there, pointing at the body. Both are in the shape's own space, so they don't change when you move or turn the shape.
- **`hitDistance`** is the gap between the two, and is negative when they overlap. A point inside a body gets the nearest surface point, the outward normal and a negative distance, whatever `maxDistance` is.
- **Triggers** are found only with `shouldHitTriggers: true`.
- **Bodies you have just added** are found straight away, by raycasts too, without waiting for a step.
- A query shape with its own offset, such as a sphere with a `center`, keeps that offset.

### Networked Queries (Async)

`shapeCastAsync`, `shapeProximityAsync` and `pointProximityAsync` take a plain shape descriptor. In networked mode they run on the server and return asynchronously; in local mode they run on the local world. Both give the same answer: `point` and `normal` are those of `hitResult` above, and `distance` is signed the same way. Unlike the Babylon calls, they also find triggers.

```ts
const result = await plugin.shapeCastAsync(
  { type: 'sphere', params: { radius: 0.5 } },
  { x: 0, y: 15, z: 0 },    // start
  { x: 0, y: -5, z: 0 },    // end
  { x: 0, y: 0, z: 0, w: 1 }, // rotation
);

if (result.hit) {
  console.log(result.hitBodyId, result.fraction, result.hitBody);
}
```

### Query Shape Limitations

Trimesh (`MESH`) and heightfield (`HEIGHTFIELD`) shapes cannot be used as query shapes for shape cast or proximity queries. This is a Rapier engine limitation. Use box, sphere, capsule, cylinder, or convex hull shapes for queries.

---

## Networking

### Architecture

```
Server (60 Hz physics, 20 Hz state broadcast)
  └─ WebSocket ──► Client
                     ├─ ClockSyncClient (RTT + offset estimation)
                     ├─ StateReconciler (feeds snapshots to interpolator)
                     ├─ Interpolator (Hermite spline + SLERP, configurable render delay)
                     └─ Render loop (60 Hz) queries interpolator ──► BabylonJS meshes
```

The server is fully authoritative. Clients send inputs (forces, impulses, velocity changes) and receive interpolated state. There is no client-side prediction.

### State Updates

```ts
plugin.onStateUpdate((state) => {
  console.log(`Tick: ${state.tick}, Bodies updated: ${state.bodies.length}`);
});
```

### Simulation Reset

```ts
plugin.onSimulationReset(() => {
  // Re-create local bodies (ground, constraints, etc.)
});
```

### Debug Stats

```ts
const reconciler = plugin.getReconciler();
const interpolator = reconciler.getInterpolator();
const clockSync = plugin.getClockSync();

const stats = interpolator.getStats();  // interpolated/extrapolated/stale counts
const rtt = clockSync.getRTT();         // round-trip time in ms
const offset = clockSync.getClockOffset();
```

### Bandwidth

State updates use delta compression — only bodies whose state changed since the last broadcast are sent. Binary serialization via msgpackr with custom typed array extensions keeps wire size small.

```ts
console.log(plugin.bytesSent, plugin.bytesReceived);
```

---

## Differences from Havok

### Behavioral Differences

| Feature | Havok | Rapier Plugin |
|---------|-------|---------------|
| Physics engine | Havok (proprietary) | Rapier (open source, WASM) |
| Solver | Iterative impulse solver | Superspiel/PGS solver |
| CCD | Configurable per-body | Always enabled on dynamic bodies |
| Joint friction | Native solver parameter | A zero-speed motor capped at the friction force; same braking force |
| `setTargetTransform` | Body keeps the velocity that took it to the target | Body stops at the target |
| Motor switched to NONE | Keeps spinning, friction ignored | Friction takes over |
| Position motor on an angular axis | Does nothing | Turns to the target |
| Spring and distance correction | Stiff | A spring held inside its minimum, or a distance joint started far from its length, moves back to it more slowly |
| Sleep/island management | Configurable | Managed by Rapier, not exposed |
| `COLLISION_CONTINUED` | Native event | Synthesized from active pair tracking |
| Heightfield storage | Row-major | Column-major (Rapier convention) |
| Thin-instance bodies | One body per instance | The same, in local mode. `updateBodyInstances()` also moves existing instances to their matrices, where Havok re-reads them only when the count went down. In networked mode instance bodies are not sent to the server |

### API Compatibility

The plugin implements the full `IPhysicsEnginePluginV2` interface. You can swap `HavokPlugin` for `RapierPlugin` (or `NetworkedRapierPlugin`) and existing Babylon.js physics code will work. The differences in behaviour are in the table above.

### Tuning Differences

Physics behavior may differ between Havok and Rapier because the underlying solvers work differently. Common areas where tuning may be needed:

- **Restitution (bounciness)** — Rapier tends to be slightly more bouncy at the same restitution values
- **Motor response** — velocity motors reach their speed in about the same time as Havok's for the same max force; position motors are critically damped servos
- **Stacking stability** — Rapier handles deep stacks well but may behave differently from Havok with many small overlapping bodies
- **Joint compliance** — joints under heavy load may flex differently

---

## Known Gaps and Limitations

### Not Implemented

| Feature | Status | Notes |
|---------|--------|-------|
| Thin-instance bodies in networked mode | Local only | A body on a mesh with thin instances gets one rigid body per instance in local mode, as on Havok. In networked mode those bodies are not sent to the server. |
| Soft bodies / cloth | Not supported | Rapier is a rigid body engine |
| Fluid / particle physics | Not supported | Outside Rapier's scope |
| Vehicle physics | Not built-in | Can be composed from constraints and motors |

### Partially Implemented

| Feature | Limitation |
|---------|-----------|
| Query shapes | Trimesh and heightfield cannot be used as query shapes (Rapier limitation) |
| Per-body CCD | CCD is always enabled on dynamic bodies and cannot be disabled or configured per-body |
| Container collider | Container (compound) shapes use a minimal placeholder collider internally. Children are added as separate colliders with local transforms. |

### Networking Limitations

| Limitation | Details |
|------------|---------|
| No client-side prediction | Clients display interpolated server state with a render delay (default ~150ms). Input feels slightly delayed. |
| Body count scaling | All body states are broadcast to all clients. Very large scenes (1000+ bodies) may saturate bandwidth. |
| Constraint sync | Constraints are synced by descriptor. Runtime axis limit changes are sent as updates, but initial constraint setup must happen before the double-microtask flush. |
| Asset sync | Geometry, materials, and textures are synced via content-hash deduplication. Very large meshes may cause initial join latency. |

### Platform Notes

- **WASM SIMD** — use `ComputeBackend.WASM_SIMD` for best performance on supporting browsers/runtimes. Falls back to `WASM_COMPAT` automatically.
- **Server-side** — the server uses the same Rapier WASM. For production, use the SIMD backend (`PHYSICS_BACKEND=wasm-simd`).
- **Memory** — Rapier WASM objects must be freed when disposed. The plugin handles this automatically through `dispose()` calls, but leaks can occur if bodies/constraints are abandoned without disposal.
