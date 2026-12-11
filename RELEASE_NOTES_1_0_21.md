# Release Notes — v1.0.21

This release makes the plugin behave like Babylon's Havok plugin in the places where it didn't: mass, collision events, friction and restitution, forces, and constraints. Each was measured against real Havok, and the tests now check those numbers on real Rapier. It also adds air and water (drag, buoyancy, wind and currents), named material densities, and a much larger demo.

Several fixes change how existing scenes behave. Read **Upgrading** before you update.

## Upgrading: behaviour changes

These apply to the local plugin, the networked client and the server alike.

- **Default density is 1000 kg/m³ (Havok's), not 1.** A 1 m box with no mass set now weighs 1000 kg. Pass `defaultDensity: 1` to `RapierPlugin`, `createPhysicsPlugin`, the networked plugin config, `PhysicsServer` or `PhysicsWorld` to keep the old masses.
- **`setMassProperties` replaces the computed mass instead of adding to it.** Before, a 1 m box with `{ mass: 1 }` weighed 2 kg and kept the shape's inertia. Now each field you set replaces the computed one, inertia scales with your mass, and the change takes effect immediately, not after the next step.
- **Forces last one step.** `applyForce` and `applyTorque` used to keep pushing forever, because Rapier keeps forces until reset. Now 60 N applied once to 1 kg gives 1 m/s, as in Babylon and Havok; before, it gave 60 m/s after a second. To push continuously, apply the force every frame.
- **Friction and restitution combine as in Babylon.** By default the higher restitution and the lower friction of the two bodies win, instead of the average. `restitutionCombine` and `frictionCombine` are now honoured. A 0.8 ball dropped 2 m on a plain floor now rebounds 1.26 m instead of 0.31 m.
- **Collision events follow Havok.**
  - Events are reported only for pairs where a body has enabled collision callbacks.
  - Both bodies' observables fire, each seen from its own side.
  - Triggers fire on `onTriggerCollisionObservable` only.
  - Contact points are in world space; the client ignored rotation, and the server sent collider-local points.
  - Normals point toward the other body.
- **Constraints match Havok.**
  - **Distance** is a rigid rod: the bodies can get neither closer nor further apart. It used to be a rope.
  - **Slider** turns about its axis as well as sliding along it.
  - **6-DOF:** limits of `(0, 0)` lock an axis, other limits limit it, and axes you don't list are free.
  - **Spring** is free between its min and max distance and springy outside them. It used to pull toward zero length.
  - **Collisions between jointed bodies** are off unless the constraint has `collision: true`. Before, they always collided.
  - **Motors** do nothing until you call `setAxisMotorMaxForce`. The max force caps the force or torque the motor applies.
  - **Axis friction** is a brake of up to that force or torque. It used to be a damping coefficient, so the same number now brakes differently.
  - **Server:** turning a constraint off over the network now actually removes its joint; it used to do nothing.
  - **Where we deliberately differ from Havok:**
    - When a motor is set to `NONE`, the axis's friction takes over; Havok keeps it spinning.
    - Position motors on hinges turn the joint; Havok's do nothing.
- **A warning when very different masses touch.** One console warning, or one server log line per room, appears the first time two dynamic bodies whose masses differ by more than 1000× collide. Set `massRatioWarning` to change the threshold, or to `false` to turn it off.
- **Networked triggers are now triggers on the server.** Before, the server built every trigger as a solid collider, which also suppressed trigger events.

## New

- **Air and water.**
  - `setFluidMedium` sets the air (or any fluid) around everything, with optional wind.
  - `setFluidRegion` turns any trigger body into water, with an optional current.
  - `setFluidDrag` tunes a body's drag.
  - Drag uses ½ρ·Cd·A·v² and buoyancy uses ρ·V·g at the centre of the submerged volume, so terminal speeds and floating depths match the textbook values and tilted bodies right themselves.
  - Works on the server too, through a new `set_fluid` message. See "Air and water" in the README.
- **Named densities.** `shape.density = Density.STEEL` sets a real-world density. `Density` covers air, helium, feathers, foam, balsa, cork, pine, oak, ice, water, plastic, rubber, concrete, glass, aluminium, stone, steel, iron, copper, lead and gold; add or override names with `defineDensity`, and look one up with `densityOf`. Container parts are weighted by their own density, on the server too.
- **Reference tables:** `Restitution` and `Friction` give typical values for common materials.
- **Material warnings.** A pair whose combine modes Rapier can't reproduce warns once. So does `staticFriction`, which Rapier doesn't support. Set `materialWarnings: false` to silence them.

## Demo

- Each scene is now its own module under `packages/demo/src/scenes/`.
- **Constraints** scene: a labelled rig for every constraint type, with buttons for motors, enabling and disabling the joints, collisions between jointed bodies, and a kick.
- **Air & water** scene: a tank where oak, ice, foam and pine float at their true depths and steel sinks, plus a helium balloon on a tether, a feather-and-steel drop, and wind.

## Documentation

USAGE.md's constraint, motor and friction sections are rewritten for the new behaviour, including the remaining differences from Havok. The README gains "Mass and materials", "Friction and restitution" and "Air and water" sections and an accurate demo feature list.

## Tests

955 tests, up from 913. The new suites run real Rapier and Babylon and check values measured on real Havok, or textbook physics:

- mass;
- collision events;
- bounce and slide;
- terminal speed and flotation;
- every constraint type, motor and spring.

They replace mock-based suites that checked the old values. Each new suite was also run against the old code, as a negative control, and fails there.
