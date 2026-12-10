import type RAPIER from '@dimforge/rapier3d-compat';
import type { Vec3 } from './types.js';
import { fluidGeometry, submerged, topY, projectedArea } from './fluid-geometry.js';
import type { FluidGeometry } from './fluid-geometry.js';

/** A fluid: the world's medium (air) or a region (water in a trigger shape). */
export interface FluidSettings {
  /** kg/m³, e.g. Density.AIR or Density.WATER. */
  density: number;
  /** The fluid's own motion (wind, current) in m/s. A moving region adds its own velocity. */
  velocity?: Vec3;
  /**
   * Extra damping, per second, from this fluid: a body feels a force of
   * damping × (mass of fluid it displaces) × its speed through the fluid.
   * Stands in for the energy carried off by waves, so floating bodies settle
   * instead of bobbing, while a heavy stone sinking through barely notices.
   * Default: 0 for the medium, 2 for regions.
   */
  damping?: number;
}

/** Per-body fluid settings: `false` keeps the body out of all fluids. */
export type BodyFluidSettings = false | {
  /** Replaces the drag coefficient taken from the shape (sphere 0.47, box 1.05). */
  dragCoefficient?: number;
};

export interface FluidRegion {
  body: RAPIER.RigidBody;
  settings: FluidSettings;
}

export interface FluidState {
  medium: FluidSettings | null;
  regions: FluidRegion[];
  /** Keyed by rigid-body handle. */
  bodies: Map<number, BodyFluidSettings>;
}

/** Default extra damping (per second) inside a fluid region. */
export const DEFAULT_REGION_DAMPING = 2;

/** Buoyancy and weight within this share of each other count as balanced (the body may sleep). */
const BALANCE = 0.002;

// Colliders never change shape in place (a new shape makes new colliders), so
// a collider's geometry is computed once.
const geometryCache = new WeakMap<RAPIER.Collider, FluidGeometry>();

function geometryOf(rapier: typeof RAPIER, collider: RAPIER.Collider): FluidGeometry {
  let g = geometryCache.get(collider);
  if (!g) {
    g = fluidGeometry(rapier, collider);
    geometryCache.set(collider, g);
  }
  return g;
}

interface Immersion {
  settings: FluidSettings;
  level: number;
  velocity: Vec3;
}

/**
 * Applies buoyancy and drag for one step of length `dt`, before the world
 * steps. Affects dynamic bodies: with a medium, every awake one; in regions,
 * those touching one (from last step's sensor intersections), waking a
 * sleeping body whose buoyancy no longer balances its weight.
 *
 * - Buoyancy: fluid density × submerged volume × g, upwards, at the centre of
 *   the submerged volume, for each part of the body; the rest of the body is
 *   in the medium, whose (small) buoyancy acts at the centre of mass.
 * - Everything is applied as forces for this step, so Rapier spreads them over
 *   its substeps like gravity; the bodies' handles are added to `forced`, and
 *   the caller must clear their forces after the step (resetForces).
 * - Drag: ½ ρ C_d A |v| v on the velocity relative to the fluid, with A the
 *   silhouette facing the motion, plus the fluid's damping; both integrated
 *   over the step (v' = v / (1 + (k|v| + c) dt / m)), so they slow a body
 *   down but can never reverse it. Spinning bodies are slowed the same way.
 */
export function applyFluids(
  rapier: typeof RAPIER,
  world: RAPIER.World,
  state: FluidState,
  dt: number,
  forced: Set<number>,
): void {
  const { medium, regions, bodies } = state;
  if (!medium && regions.length === 0) return;

  // Which colliders are inside which regions.
  const immersed = new Map<number, Immersion[]>();
  const candidates = new Map<number, RAPIER.RigidBody>();
  for (const region of regions) {
    const rv = region.body.linvel();
    const fv = region.settings.velocity ?? { x: 0, y: 0, z: 0 };
    const velocity = { x: rv.x + fv.x, y: rv.y + fv.y, z: rv.z + fv.z };
    for (let i = 0; i < region.body.numColliders(); i++) {
      const rc = region.body.collider(i);
      const level = topY(geometryOf(rapier, rc), rc.translation(), rc.rotation());
      world.intersectionPairsWith(rc, (other) => {
        const rb = other.parent();
        if (!rb || rb.handle === region.body.handle) return;
        let list = immersed.get(other.handle);
        if (!list) immersed.set(other.handle, (list = []));
        list.push({ settings: region.settings, level, velocity });
        candidates.set(rb.handle, rb);
      });
    }
  }
  if (medium) world.forEachActiveRigidBody((rb) => candidates.set(rb.handle, rb));

  const g = world.gravity;
  const gLen = Math.hypot(g.x, g.y, g.z);
  const up = gLen > 0 ? { x: -g.x / gLen, y: -g.y / gLen, z: -g.z / gLen } : { x: 0, y: 1, z: 0 };
  const mediumDensity = medium?.density ?? 0;
  const mediumVelocity = medium?.velocity ?? { x: 0, y: 0, z: 0 };
  const mediumDamping = medium?.damping ?? 0;

  for (const rb of candidates.values()) {
    if (!rb.isDynamic()) continue;
    const settings = bodies.get(rb.handle);
    if (settings === false) continue;
    const mass = rb.mass();
    if (!(mass > 0)) continue;

    // Per collider: buoyancy in regions (at the centre of the submerged part),
    // and the terms of drag, gathered for the whole body.
    let pointForces: Array<{ j: number; at: Vec3 }> | null = null;
    let lift = 0; // total buoyancy, N
    let mediumLift = 0; // the part of it from the medium, applied at the centre of mass
    let fluidMass = 0; // Σ ρ V: weights the fluid's velocity
    let mx = 0, my = 0, mz = 0; // Σ ρ V u
    let dampingRate = 0; // Σ rate × ρ V (kg/s): damping scales with the fluid displaced
    let volume = 0;
    const parts: Array<{ g: FluidGeometry; rot: RAPIER.Rotation; rho: number }> = [];
    const n = rb.numColliders();
    for (let i = 0; i < n; i++) {
      const c = rb.collider(i);
      if (c.isSensor()) continue;
      const geo = geometryOf(rapier, c);
      const rot = c.rotation();
      const total = geo.volume;
      // The densest region this part touches; among equals, the higher surface.
      let region: Immersion | undefined;
      const list = immersed.get(c.handle);
      if (list) for (const im of list) {
        if (!region || im.settings.density > region.settings.density
          || (im.settings.density === region.settings.density && im.level > region.level)) region = im;
      }
      let inside = 0;
      if (region && total > 0) {
        const sub = submerged(geo, c.translation(), rot, region.level);
        inside = Math.min(sub.volume, total);
        if (inside > 0) {
          const j = region.settings.density * inside * gLen;
          (pointForces ??= []).push({ j, at: sub.centroid });
          lift += j;
        }
      }
      const outside = total - inside;
      if (mediumDensity > 0 && outside > 0) {
        const j = mediumDensity * outside * gLen;
        mediumLift += j;
        lift += j;
      }
      // Drag weights: a part with no volume (open mesh) counts as wholly in its fluid.
      const share = total > 0 ? total : 1;
      const inShare = total > 0 ? inside : (region ? 1 : 0);
      const outShare = share - inShare;
      const rho = region ? (region.settings.density * inShare + mediumDensity * outShare) / share : mediumDensity;
      if (region && inShare > 0) {
        const m = region.settings.density * inShare;
        fluidMass += m;
        mx += region.velocity.x * m; my += region.velocity.y * m; mz += region.velocity.z * m;
        dampingRate += (region.settings.damping ?? DEFAULT_REGION_DAMPING) * m;
      }
      if (outShare > 0 && mediumDensity > 0) {
        const m = mediumDensity * outShare;
        fluidMass += m;
        mx += mediumVelocity.x * m; my += mediumVelocity.y * m; mz += mediumVelocity.z * m;
        dampingRate += mediumDamping * m;
      }
      volume += share;
      parts.push({ g: geo, rot, rho });
    }
    if (parts.length === 0 || volume <= 0) continue;
    const size = Math.cbrt(volume);

    // Let a body sleep only once buoyancy balances its weight (force and
    // torque); otherwise Rapier can put a slowly bobbing body to sleep off
    // its resting depth. Air alone never matters here.
    let unbalanced = false;
    if (pointForces) {
      const weight = mass * gLen;
      unbalanced = Math.abs(lift - weight) > BALANCE * weight;
      if (!unbalanced) {
        const com = rb.worldCom();
        let tx = 0, ty = 0, tz = 0;
        for (const { j, at } of pointForces) {
          const rx = at.x - com.x, ry = at.y - com.y, rz = at.z - com.z;
          tx += (ry * up.z - rz * up.y) * j; ty += (rz * up.x - rx * up.z) * j; tz += (rx * up.y - ry * up.x) * j;
        }
        unbalanced = Math.hypot(tx, ty, tz) > BALANCE * weight * size;
      }
      if (rb.isSleeping()) {
        if (!unbalanced) continue;
        rb.wakeUp();
      }
      for (const { j, at } of pointForces) rb.addForceAtPoint({ x: up.x * j, y: up.y * j, z: up.z * j }, at, unbalanced);
    }

    // Drag on the velocity relative to the fluid, taken at mid-step (after
    // half the step's gravity and buoyancy), so a terminal speed comes out
    // right rather than half a step's acceleration too fast. Medium buoyancy
    // joins it in one force at the centre of mass.
    const v = rb.linvel();
    const gs = rb.gravityScale();
    const half = dt / 2;
    const fx0 = fluidMass > 0 ? mx / fluidMass : 0, fy0 = fluidMass > 0 ? my / fluidMass : 0, fz0 = fluidMass > 0 ? mz / fluidMass : 0;
    const rel = {
      x: v.x + (g.x * gs + (up.x * lift) / mass) * half - fx0,
      y: v.y + (g.y * gs + (up.y * lift) / mass) * half - fy0,
      z: v.z + (g.z * gs + (up.z * lift) / mass) * half - fz0,
    };
    const speed = Math.hypot(rel.x, rel.y, rel.z);
    const c = dampingRate / mass; // per second
    let force = { x: up.x * mediumLift, y: up.y * mediumLift, z: up.z * mediumLift };
    if (speed > 1e-9) {
      const dir = { x: rel.x / speed, y: rel.y / speed, z: rel.z / speed };
      let k = 0; // ½ Σ ρ C_d A
      for (const p of parts) {
        const cd = settings && settings.dragCoefficient !== undefined ? settings.dragCoefficient : p.g.dragCoefficient;
        k += 0.5 * p.rho * cd * projectedArea(p.g, p.rot, dir);
      }
      // The velocity change over the step, as a force spread over Rapier's substeps.
      const f = 1 / (1 + (k * speed / mass + c) * dt);
      force = add(force, scale(rel, ((f - 1) * mass) / dt));
    }
    if (force.x !== 0 || force.y !== 0 || force.z !== 0) rb.addForce(force, unbalanced);
    forced.add(rb.handle);

    // Spin: the surface moves at about ω·L, so the drag torque is about ½ ρ C_d A L³ ω².
    const w = rb.angvel();
    const spin = Math.hypot(w.x, w.y, w.z);
    if (spin > 1e-9) {
      const length = size / 2;
      let kSpin = 0;
      for (const p of parts) kSpin += 0.5 * p.rho * p.g.dragCoefficient * projectedArea(p.g, p.rot, up) * length ** 3;
      const inertia = mass * length * length * (2 / 3);
      const f = 1 / (1 + (kSpin * spin / inertia + c) * dt);
      if (f < 1) rb.setAngvel({ x: w.x * f, y: w.y * f, z: w.z * f }, false);
    }
  }
}

/**
 * Wakes every dynamic body. Call when fluid settings change: sleeping bodies
 * get no fluid forces, so a new wind or current would otherwise pass them by.
 */
export function wakeDynamicBodies(world: RAPIER.World): void {
  world.forEachRigidBody((rb) => {
    if (rb.isDynamic() && rb.isSleeping()) rb.wakeUp();
  });
}

/**
 * Clears the forces and torques of the given bodies after a step. Rapier keeps
 * a force until it is reset; Babylon's applyForce (like Havok) lasts one step.
 */
export function resetForces(world: RAPIER.World, handles: Set<number>): void {
  for (const handle of handles) {
    const rb = world.getRigidBody(handle);
    if (!rb) continue;
    rb.resetForces(false);
    rb.resetTorques(false);
  }
  handles.clear();
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/**
 * Checks fluid settings from an untrusted source (a network message) and
 * returns a clean copy; throws a RangeError for anything invalid.
 */
export function validFluidSettings(input: unknown): FluidSettings {
  const s = input as Partial<FluidSettings> | null;
  if (!s || typeof s !== 'object') throw new RangeError('Fluid settings must be an object');
  if (!finite(s.density) || s.density < 0) throw new RangeError(`Fluid density must be a finite number >= 0, got ${String(s.density)}`);
  if (s.damping !== undefined && (!finite(s.damping) || s.damping < 0)) throw new RangeError(`Fluid damping must be a finite number >= 0, got ${String(s.damping)}`);
  const v = s.velocity;
  if (v !== undefined && !(v && finite(v.x) && finite(v.y) && finite(v.z))) throw new RangeError('Fluid velocity must be { x, y, z } with finite numbers');
  return { density: s.density, velocity: v ? { x: v.x, y: v.y, z: v.z } : undefined, damping: s.damping };
}

/** Checks per-body fluid settings from an untrusted source; throws a RangeError for anything invalid. */
export function validBodyFluidSettings(input: unknown): BodyFluidSettings {
  if (input === false) return false;
  const s = input as { dragCoefficient?: unknown } | null;
  if (!s || typeof s !== 'object') throw new RangeError('Body fluid settings must be false or an object');
  if (s.dragCoefficient !== undefined && (!finite(s.dragCoefficient) || s.dragCoefficient < 0)) {
    throw new RangeError(`Drag coefficient must be a finite number >= 0, got ${String(s.dragCoefficient)}`);
  }
  return { dragCoefficient: s.dragCoefficient as number | undefined };
}

function add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function scale(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}
