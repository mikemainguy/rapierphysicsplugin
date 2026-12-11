import type RAPIER from '@dimforge/rapier3d-compat';
import {
  contactInfo, orderColliders, excessiveMassRatio, massRatioWarningText,
  combineModeMismatch, combineModeWarningText, DEFAULT_FRICTION_COMBINE, DEFAULT_RESTITUTION_COMBINE,
  applyFluids, resetForces, stepJoints, stepKinematicVelocities,
} from '@rapierphysicsplugin/shared';
import type { FluidRegion, BodyFluidSettings } from '@rapierphysicsplugin/shared';
import type { CollisionEventData } from '@rapierphysicsplugin/shared';
import type { PhysicsWorldContext } from './pw-types.js';

function checkMassRatio(ctx: PhysicsWorldContext, a: RAPIER.Collider, b: RAPIER.Collider, idA: string, idB: string): void {
  const limit = ctx.massRatioWarning;
  if (limit === false || ctx.massRatioWarned) return;
  const r = excessiveMassRatio(a, b, limit);
  if (!r) return;
  ctx.massRatioWarned = true;
  ctx.logger.warn({ bodyIdA: idA, bodyIdB: idB, massA: r.mass1, massB: r.mass2, ratio: r.ratio }, massRatioWarningText(idA, idB, r, limit));
}

function checkCombineModes(ctx: PhysicsWorldContext, idA: string, idB: string): void {
  if (!ctx.materialWarnings || ctx.combineModeWarned) return;
  const a = ctx.bodyCombineModes.get(idA);
  const b = ctx.bodyCombineModes.get(idB);
  if (!a && !b) return;
  const restitution = combineModeMismatch(a?.restitution ?? DEFAULT_RESTITUTION_COMBINE, b?.restitution ?? DEFAULT_RESTITUTION_COMBINE);
  const friction = combineModeMismatch(a?.friction ?? DEFAULT_FRICTION_COMBINE, b?.friction ?? DEFAULT_FRICTION_COMBINE);
  const mismatch = restitution ? ['restitution', restitution] as const : friction ? ['friction', friction] as const : null;
  if (!mismatch) return;
  ctx.combineModeWarned = true;
  ctx.logger.warn({ bodyIdA: idA, bodyIdB: idB, property: mismatch[0] }, combineModeWarningText(idA, idB, mismatch[0], mismatch[1]));
}

function stepFluids(ctx: PhysicsWorldContext): void {
  if (!ctx.fluidMedium && ctx.fluidRegions.size === 0) return;
  const regions: FluidRegion[] = [];
  for (const [id, settings] of ctx.fluidRegions) {
    const body = ctx.bodyMap.get(id);
    if (body) regions.push({ body, settings });
  }
  const bodies = new Map<number, BodyFluidSettings>();
  for (const [id, settings] of ctx.fluidBodies) {
    const body = ctx.bodyMap.get(id);
    if (body) bodies.set(body.handle, settings);
  }
  applyFluids(ctx.rapier, ctx.world, { medium: ctx.fluidMedium, regions, bodies }, ctx.world.timestep, ctx.forcedBodies);
}

export function stepWorld(ctx: PhysicsWorldContext): CollisionEventData[] {
  stepKinematicVelocities(ctx.world, ctx.kinematicVelocities);
  stepFluids(ctx);
  stepJoints(ctx.world);
  ctx.world.step(ctx.eventQueue);
  // Forces (applyForce inputs, fluids) last one step, as in Babylon and Havok.
  resetForces(ctx.world, ctx.forcedBodies);
  // The step has brought the broad phase up to date.
  ctx.pendingColliders.clear();
  ctx.steppedColliderCount = ctx.world.colliders.len();
  ctx.removedSinceStep = false;

  const events: CollisionEventData[] = [];
  const eventedPairs = new Set<string>();

  ctx.eventQueue.drainCollisionEvents((handle1, handle2, started) => {
    const pairKey = handle1 < handle2 ? `${handle1}_${handle2}` : `${handle2}_${handle1}`;
    eventedPairs.add(pairKey);

    const c1 = ctx.world.getCollider(handle1);
    const c2 = ctx.world.getCollider(handle2);
    if (!c1 || !c2) {
      ctx.activeCollisionPairs.delete(pairKey);
      return;
    }
    const [colliderA, colliderB] = orderColliders(c1, c2);
    const bodyIdA = ctx.colliderHandleToBodyId.get(colliderA.handle);
    const bodyIdB = ctx.colliderHandleToBodyId.get(colliderB.handle);
    if (!bodyIdA || !bodyIdB) return;

    const isSensor = colliderA.isSensor() || colliderB.isSensor();
    if (isSensor) {
      const type = started ? 'TRIGGER_ENTERED' : 'TRIGGER_EXITED';
      events.push({ bodyIdA, bodyIdB, type, point: null, normal: null, impulse: 0 });
    } else if (started) {
      ctx.activeCollisionPairs.add(pairKey);
      checkMassRatio(ctx, colliderA, colliderB, bodyIdA, bodyIdB);
      checkCombineModes(ctx, bodyIdA, bodyIdB);
      events.push(collisionEvent('COLLISION_STARTED', ctx, colliderA, colliderB, bodyIdA, bodyIdB));
    } else {
      ctx.activeCollisionPairs.delete(pairKey);
      events.push({ bodyIdA, bodyIdB, type: 'COLLISION_FINISHED', point: null, normal: null, impulse: 0 });
    }
  });

  // Emit COLLISION_CONTINUED for active pairs with no Rapier event this frame
  for (const pairKey of ctx.activeCollisionPairs) {
    if (eventedPairs.has(pairKey)) continue;

    const [h1Str, h2Str] = pairKey.split('_');
    const c1 = ctx.world.getCollider(Number(h1Str));
    const c2 = ctx.world.getCollider(Number(h2Str));
    if (!c1 || !c2) {
      ctx.activeCollisionPairs.delete(pairKey);
      continue;
    }
    const [colliderA, colliderB] = orderColliders(c1, c2);
    const bodyIdA = ctx.colliderHandleToBodyId.get(colliderA.handle);
    const bodyIdB = ctx.colliderHandleToBodyId.get(colliderB.handle);
    if (!bodyIdA || !bodyIdB) {
      ctx.activeCollisionPairs.delete(pairKey);
      continue;
    }
    events.push(collisionEvent('COLLISION_CONTINUED', ctx, colliderA, colliderB, bodyIdA, bodyIdB));
  }

  if (events.length > 0 && ctx.logger.isLevelEnabled('trace')) {
    for (const e of events) {
      // Check if either body is kinematic
      const bodyA = ctx.bodyMap.get(e.bodyIdA);
      const bodyB = ctx.bodyMap.get(e.bodyIdB);
      const aKin = bodyA?.isKinematic() ?? false;
      const bKin = bodyB?.isKinematic() ?? false;
      if (aKin || bKin) {
        const kinId = aKin ? e.bodyIdA : e.bodyIdB;
        const dynId = aKin ? e.bodyIdB : e.bodyIdA;
        const dynBody = aKin ? bodyB : bodyA;
        const lv = dynBody?.linvel();
        ctx.logger.trace({
          type: e.type,
          kinematic: kinId,
          dynamic: dynId,
          impulse: e.impulse,
          dynVel: lv ? { x: lv.x, y: lv.y, z: lv.z } : undefined,
        }, 'kinematic collision');
      }
    }
  }

  return events;
}

function collisionEvent(
  type: 'COLLISION_STARTED' | 'COLLISION_CONTINUED',
  ctx: PhysicsWorldContext,
  colliderA: RAPIER.Collider,
  colliderB: RAPIER.Collider,
  bodyIdA: string,
  bodyIdB: string,
): CollisionEventData {
  const c = contactInfo(ctx.world, colliderA, colliderB);
  return {
    bodyIdA,
    bodyIdB,
    type,
    point: c?.point ?? null,
    normal: c?.normal ?? null,
    impulse: c?.impulse ?? 0,
    distance: c?.distance ?? 0,
  };
}
