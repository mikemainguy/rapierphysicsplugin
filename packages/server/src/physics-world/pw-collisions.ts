import type RAPIER from '@dimforge/rapier3d-compat';
import {
  contactInfo, excessiveMassRatio, massRatioWarningText,
  combineModeMismatch, combineModeWarningText, DEFAULT_FRICTION_COMBINE, DEFAULT_RESTITUTION_COMBINE,
  applyFluids, stepSimulation, drainCollisionPairs,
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
  stepSimulation(ctx, () => stepFluids(ctx));

  const events: CollisionEventData[] = [];
  drainCollisionPairs(
    ctx.world, ctx.eventQueue, ctx.activeCollisionPairs,
    (collider) => ctx.colliderHandleToBodyId.get(collider.handle) || null,
    (type, { colliderA, colliderB, a: bodyIdA, b: bodyIdB }) => {
      if (type === 'COLLISION_STARTED') {
        checkMassRatio(ctx, colliderA, colliderB, bodyIdA, bodyIdB);
        checkCombineModes(ctx, bodyIdA, bodyIdB);
      }
      if (type === 'COLLISION_STARTED' || type === 'COLLISION_CONTINUED') {
        events.push(collisionEvent(type, ctx, colliderA, colliderB, bodyIdA, bodyIdB));
      } else {
        events.push({ bodyIdA, bodyIdB, type, point: null, normal: null, impulse: 0 });
      }
    },
  );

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
