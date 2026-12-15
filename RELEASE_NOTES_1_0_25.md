# Release Notes — v1.0.25

This release makes six-DOF soft limits work: a limit with a `stiffness` springs back beyond its range on any linear or angular axis, as it does in Babylon's Havok plugin. Before, only the distance axis (`SpringConstraint`) was soft. Every other limit with a stiffness was a hard stop.

## Upgrading: behaviour changes

- **A `Physics6DoFConstraint` limit with a `stiffness` is now soft.** If your scene sets a stiffness on a linear or angular limit, the body now goes past the limit and is sprung back, instead of stopping dead. To keep a hard stop, leave the stiffness out.
- **A limit of `(0, 0)` is still locked, stiffness or not.** That's what Havok does too. To spring around one angle or position, give the limit a small range, such as `±0.01`.

## Fixes

### Soft limits on six-DOF axes

- Between `minLimit` and `maxLimit` the axis is free, and its own motor or friction works as usual. Beyond them, a spring pulls it back to the nearest limit.
- Both numbers are SI, as measured on Havok: `stiffness` in N/m or N·m/rad, `damping` in N·s/m or N·m·s/rad. The distance spring's 14.5× damping scale doesn't apply here.
- Checked against real Havok (@babylonjs/havok 1.3.11) with a 1 kg, 1 m cube on a soft axis, in `constraints-real.test.ts`:

| Rig | Havok | Rapier |
|---|---|---|
| Angular, ±0.01 rad, k 10, spun at 2 rad/s: first peak | 0.265 rad | 0.261 rad |
| Same, k 40 | 0.138 | 0.135 |
| Angular, ±0.3 rad, k 10: free to 0.3, peak | 0.552 | 0.548 |
| Angular, ±0.01, k 10, damping 0.2: first peak | 0.237 | 0.237 |
| Linear, ±0.01 m, k 10, pushed at 1 m/s: first peak | 0.326 m | 0.323 m |
| Same, damping 1 | 0.261 | 0.262 |

Havok also loses about 3% of each swing to its own solver; this plugin doesn't copy that, so an undamped soft limit rings a little longer here.

- Changing a soft axis after creation rebuilds the joint, so a new range, stiffness or motor takes effect.
- Client and server share this code. In networked mode the server simulates soft limits the same way.
