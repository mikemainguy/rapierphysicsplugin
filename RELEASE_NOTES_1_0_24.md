# Release Notes — v1.0.24

This release closes a gap in networked mode: what you set on a shape or a body now reaches the server, whenever you set it. Collision filter masks were never sent at all, and triggers, materials, density and mass were sent only if they were set in the same tick the body was made.

Some of this changes how an existing networked scene behaves. Read **Upgrading** before you update.

## Upgrading: behaviour changes

Update clients and server together. A server older than 1.0.24 ignores the masks and the new message without an error, so a new client against an old server behaves as before.

- **Collision filter masks are now enforced on the server.** If your networked scene sets `filterMembershipMask` or `filterCollideMask`, bodies that the masks keep apart used to collide on the server anyway. They now pass through each other, as they do in local mode and on Havok. Bits 0–15 are used, as in 1.0.23.
- **A change made after a body exists now takes effect.** `shape.isTrigger`, `shape.material`, `shape.density` and `body.setMassProperties` used to change only the local copy once the body had been sent. They now change the server's body.
- **Other clients' copies of a body carry its trigger flag, masks and material.** A raycast on one client against a trigger made by another now misses unless `shouldHitTriggers` is true, and follows the masks, as it does for the client's own bodies.

## Fixes

### Filter masks reach the server

- A body's masks go to the server in its descriptor and the server builds its colliders with them.
- Before, a ball in a group the floor ignored still rested on the floor on the server.

### Changes after a body is sent

One new message, `UPDATE_BODY`, carries a change to any of these from any client, not only the one that made the body:

| Changed with | What the server does |
|---|---|
| `shape.isTrigger` | Turns the body's colliders into triggers, or back into solids |
| `shape.filterMembershipMask`, `shape.filterCollideMask` | Sets that mask and keeps the other |
| `shape.material` | Sets friction, restitution and both combine modes, by local mode's rules: a value left out keeps what it had, and a combine mode left out goes back to Babylon's default |
| `shape.density`, `body.setMassProperties` | Sets mass, centre of mass and inertia to exactly what the client computed |

- The server keeps each change, so a client that joins later gets the body as it is now.
- It passes each change to the other clients, whose copies follow. A change that came from the server is not sent back.
- A body resting on a floor that becomes a trigger, or that stops colliding with it, wakes and falls.
- Values that are not valid (a negative friction, a mask that is not a whole number, a centre of mass without `z`) are refused with an error to the sender, and nothing changes.

Before these fixes, on the server: a floor turned into a trigger stayed solid; friction set to 0.9 stayed at 0.2; and a 2000 kg box set to 7 kg stayed at 2000 kg.

## Limits

- **Per body, not per part.** A container's parts all take the container's trigger flag, masks and material.
- **Restart.** Restarting the simulation puts the room's initial bodies back as the room was created, so later changes to those are dropped.
- **Mass on other clients.** Other clients' copies of a body do not take its mass. Only the server's body, which is the one simulated, and the descriptor sent to late joiners do.
- **Thin instances** are still not sent to the server in networked mode.

## For people embedding the server or the shared package

- New message type `MessageType.UPDATE_BODY` with `{ bodyId, updates: BodyUpdates }`, in both directions.
- `BodyDescriptor` gains `filterMembershipMask` and `filterCollideMask`.
- Server: `Room.updateBody(bodyId, updates, exceptClientId?)` and `PhysicsWorld.updateBody(id, updates)`.
- Client: `PhysicsSyncClient.updateBody(bodyId, updates)` and `onBodyUpdated(callback)`.
- New in shared: the `BodyUpdates` type, `validBodyUpdates`, `applyBodyUpdates`, `descriptorWithUpdates`, `packGroups` and `groupsInteract`.
- The binary wire format is unchanged.

## Testing

- 1180 tests (was 1130).
- Each of the four gaps was first shown by a test that failed against a real server: two real networked clients and a real `PhysicsServer` over WebSockets, reading the server's own colliders and bodies.
- New suites cover the update message at the server (applied, passed on, stored for late joiners, refused when not valid) and the shared helpers.
