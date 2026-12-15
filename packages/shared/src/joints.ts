/**
 * Babylon constraints as Rapier joints, shared by the client plugin and the
 * server so both build the same joint.
 *
 * Babylon describes every constraint as six axes in a frame on each body (X
 * along axisA, Y along perpAxisA) plus a distance axis, each FREE, LIMITED or
 * LOCKED, with an optional motor and friction. The types only differ in which
 * axes start locked; this mirrors Babylon's Havok plugin:
 *
 * | type            | locked                         | limited            |
 * |-----------------|--------------------------------|--------------------|
 * | ball_and_socket | linear X Y Z                   |                    |
 * | hinge           | linear X Y Z, angular Y Z      |                    |
 * | slider          | linear Y Z, angular Y Z        |                    |
 * | prismatic       | all but linear X               |                    |
 * | lock            | all                            |                    |
 * | distance        |                                | distance [d, d]    |
 * | six_dof         | limits with min = max = 0      | other given limits |
 *
 * Axes not listed are free. A distance limit becomes a Rapier rope joint with
 * the limits on its coupled distance; with a stiffness (Babylon's spring) the
 * limits are soft: free inside [min, max], a spring outside it, updated each
 * step by stepJoints. Everything else is one Rapier generic joint, where a
 * limited linear or angular axis with a stiffness is soft the same way (as in
 * Havok; measured on @babylonjs/havok 1.3.11, a 1 kg 1 m cube on a soft
 * angular Z limit: stiffness and damping are both SI, N·m/rad and N·m·s/rad,
 * unlike the distance spring's damping). A limit with min = max = 0 is locked
 * even with a stiffness, as Havok does: a soft hold at a point needs a range.
 *
 * Motors and friction follow what Havok does:
 * - A motor pushes with at most its max force (force or torque); with no max
 *   force set it does nothing.
 * - A velocity motor holds its target speed; a position motor drives to its
 *   target and stops there.
 * - Friction brakes the axis with at most that force, when no motor is on.
 * Two Havok quirks are not copied: switching a motor to NONE hands the axis
 * back to its friction (Havok keeps it spinning), and position motors work on
 * hinges (in Havok they do nothing).
 */
import type RAPIER from '@dimforge/rapier3d-compat';
import type { ConstraintDescriptor, ConstraintUpdates, Vec3 } from './types.js';
import { multiplyQuat, quatFromBasis, rotateInverse } from './math.js';

/** Babylon's PhysicsConstraintAxisLimitMode. */
export const AxisMode = { FREE: 0, LIMITED: 1, LOCKED: 2 } as const;
/** Babylon's PhysicsConstraintMotorType. */
export const MotorType = { NONE: 0, VELOCITY: 1, POSITION: 2 } as const;
/** Babylon's PhysicsConstraintAxis.LINEAR_DISTANCE. */
export const DISTANCE_AXIS = 6;

/** One axis's state: what the constraint type sets, overlaid with setAxis* calls. */
export interface JointAxisSettings {
  mode?: number;
  minLimit?: number;
  maxLimit?: number;
  /** Soft limit: spring stiffness and damping outside [min, max] (any limited axis; see the top of this file). */
  stiffness?: number;
  damping?: number;
  friction?: number;
  motorType?: number;
  motorTarget?: number;
  motorMaxForce?: number;
}

export type JointAxes = Map<number, JointAxisSettings>;

/** Velocity motors and friction: how hard Rapier holds the target speed (within max force). */
const VELOCITY_FACTOR = 1e4;
/** Position motors: a stiff, critically damped servo (within max force). */
const POSITION_STIFFNESS = 400;
const POSITION_DAMPING = 40;
const UNLIMITED = 1e9;
/**
 * Havok's spring damping, measured: stiffness acts as SI (N/m), but a damping
 * of c behaves like about 14.5·c N·s/m (14.1–14.9 for k 5–50, m 1–4).
 */
export const HAVOK_SPRING_DAMPING_SCALE = 14.5;
/** Rods (distance min > 0): how hard a too-short rod is pushed back out (acceleration-based). */
const ROD_STIFFNESS = 3600;
const ROD_DAMPING = 120;

const LOCK_LINEAR = [0, 1, 2];
const LOCKED_BY_TYPE: Record<string, number[]> = {
  ball_and_socket: LOCK_LINEAR,
  hinge: [0, 1, 2, 4, 5],
  slider: [1, 2, 4, 5],
  prismatic: [1, 2, 3, 4, 5],
  lock: [0, 1, 2, 3, 4, 5],
};

/** The axes a constraint type starts with, as Babylon's Havok plugin sets them. */
export function baseJointAxes(desc: ConstraintDescriptor): JointAxes {
  const axes: JointAxes = new Map();
  for (const axis of LOCKED_BY_TYPE[desc.type] ?? []) axes.set(axis, { mode: AxisMode.LOCKED });

  if (desc.type === 'distance') {
    const d = desc.maxDistance ?? 0;
    axes.set(DISTANCE_AXIS, { mode: AxisMode.LIMITED, minLimit: d, maxLimit: d });
  } else if (desc.type === 'six_dof' || desc.type === 'spring') {
    for (const l of desc.limits ?? []) {
      if (l.minLimit === 0 && l.maxLimit === 0) {
        axes.set(l.axis, { mode: AxisMode.LOCKED });
      } else if (l.minLimit !== undefined || l.maxLimit !== undefined) {
        axes.set(l.axis, { mode: AxisMode.LIMITED, minLimit: l.minLimit, maxLimit: l.maxLimit, stiffness: l.stiffness, damping: l.damping });
      }
    }
    // Descriptors from older clients: spring as min/max distance with stiffness.
    if (desc.type === 'spring' && !axes.has(DISTANCE_AXIS)) {
      axes.set(DISTANCE_AXIS, {
        mode: AxisMode.LIMITED, minLimit: desc.minDistance ?? 0, maxLimit: desc.maxDistance ?? 0,
        stiffness: desc.stiffness, damping: desc.damping,
      });
    }
  }
  return axes;
}

/** The base axes with the per-axis settings made since (setAxisMode, limits, motors, friction) on top. */
export function effectiveJointAxes(desc: ConstraintDescriptor, overrides?: JointAxes): JointAxes {
  const axes = baseJointAxes(desc);
  for (const [axis, o] of overrides ?? []) {
    const merged = { ...axes.get(axis) };
    for (const [k, v] of Object.entries(o)) if (v !== undefined) (merged as Record<string, unknown>)[k] = v;
    axes.set(axis, merged);
  }
  return axes;
}

// --- Frames ---

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z);
  return len > 0 ? { x: v.x / len, y: v.y / len, z: v.z / len } : { x: 1, y: 0, z: 0 };
}

const cross = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

/** Babylon's Vector3.getNormalToRef: the perpendicular Havok uses when perpAxis is not given. */
export function babylonNormalTo(v: Vec3): Vec3 {
  const radius = Math.hypot(v.x, v.y, v.z);
  let theta = Math.acos(v.y / radius);
  const phi = Math.atan2(v.z, v.x);
  theta += theta > Math.PI / 2 ? -Math.PI / 2 : Math.PI / 2;
  return { x: radius * Math.sin(theta) * Math.cos(phi), y: radius * Math.cos(theta), z: radius * Math.sin(theta) * Math.sin(phi) };
}

/** Rotation whose X axis is `axis` and Y axis is `perp` (made perpendicular), as in Havok's constraint frames. */
export function jointFrame(axis: Vec3 | undefined, perp: Vec3 | undefined): { x: number; y: number; z: number; w: number } {
  const x = normalize(axis ?? { x: 1, y: 0, z: 0 });
  let p = perp ?? babylonNormalTo(x);
  const along = p.x * x.x + p.y * x.y + p.z * x.z;
  p = { x: p.x - along * x.x, y: p.y - along * x.y, z: p.z - along * x.z };
  const y = Math.hypot(p.x, p.y, p.z) > 1e-9 ? normalize(p) : normalize(babylonNormalTo(x));
  const z = cross(x, y);
  return quatFromBasis(x.x, x.y, x.z, y.x, y.y, y.z, z.x, z.y, z.z);
}

// --- Building joints ---

type RawJoints = {
  jointSetLimits(h: number, axis: number, min: number, max: number): void;
  jointConfigureMotor(h: number, axis: number, pos: number, vel: number, stiffness: number, damping: number): void;
  jointConfigureMotorVelocity(h: number, axis: number, vel: number, factor: number): void;
  jointConfigureMotorPosition(h: number, axis: number, pos: number, stiffness: number, damping: number): void;
  jointConfigureMotorModel(h: number, axis: number, model: number): void;
  jointSetMotorMaxForce(h: number, axis: number, maxForce: number): void;
};
const raw = (joint: RAPIER.ImpulseJoint) => (joint as unknown as { rawSet: RawJoints }).rawSet;
/** Rapier's MotorModel. */
const ACCELERATION_BASED = 0;
const FORCE_BASED = 1;

/** A distance joint whose range is kept each step: soft (spring) or a rod's lower bound. */
interface SoftDistance { min: number; max: number; stiffness: number; damping: number; soft: boolean }
/** Spring (soft distance) joints per world, updated each step. */
const softJoints = new WeakMap<RAPIER.World, Map<RAPIER.ImpulseJoint, SoftDistance>>();
type Quat4 = { x: number; y: number; z: number; w: number };
/** A generic joint's soft-limited axis: a spring back to [min, max] when it's outside (stiffness, damping SI). */
interface SoftAxis { axis: number; min: number; max: number; stiffness: number; damping: number; settings: JointAxisSettings }
/** A generic joint's soft axes, and its frames on each body (to measure where each axis is). */
interface SoftAxes { axes: SoftAxis[]; f1: Quat4; f2: Quat4; outside: boolean[] }
const softAxisJoints = new WeakMap<RAPIER.World, Map<RAPIER.ImpulseJoint, SoftAxes>>();
const isSoft = (s: JointAxisSettings | undefined) => s?.mode === AxisMode.LIMITED && (s.stiffness ?? 0) > 0;

const isDistanceJoint = (axes: JointAxes) => {
  const d = axes.get(DISTANCE_AXIS);
  return d !== undefined && d.mode !== undefined && d.mode !== AxisMode.FREE;
};

/**
 * Creates the Rapier joint for a constraint. `overrides` are the per-axis
 * settings made after creation (they survive rebuilding the joint).
 * Bodies joined by a constraint don't collide unless desc.collision is true,
 * as in Babylon.
 */
export function createJoint(
  rapier: typeof RAPIER,
  world: RAPIER.World,
  desc: ConstraintDescriptor,
  rbA: RAPIER.RigidBody,
  rbB: RAPIER.RigidBody,
  overrides?: JointAxes,
): RAPIER.ImpulseJoint {
  const axes = effectiveJointAxes(desc, overrides);
  const pivotA = desc.pivotA ?? { x: 0, y: 0, z: 0 };
  const pivotB = desc.pivotB ?? { x: 0, y: 0, z: 0 };
  const a1 = new rapier.Vector3(pivotA.x, pivotA.y, pivotA.z);
  const a2 = new rapier.Vector3(pivotB.x, pivotB.y, pivotB.z);

  let joint: RAPIER.ImpulseJoint;
  if (isDistanceJoint(axes)) {
    // Other axes of a distance constraint stay free (Rapier has no distance axis on a generic joint).
    const d = axes.get(DISTANCE_AXIS)!;
    const min = d.mode === AxisMode.LOCKED ? 0 : d.minLimit ?? 0;
    const max = d.mode === AxisMode.LOCKED ? 0 : d.maxLimit ?? UNLIMITED;
    let watch: SoftDistance | null = null;
    if (d.stiffness) {
      joint = world.createImpulseJoint(rapier.JointData.spring(max, 0, 0, a1, a2), rbA, rbB, true);
      watch = { min, max, stiffness: d.stiffness, damping: (d.damping ?? 0) * HAVOK_SPRING_DAMPING_SCALE, soft: true };
    } else {
      // Rapier's rope enforces only its maximum; a rod's minimum is held by a motor (stepJoints).
      joint = world.createImpulseJoint(rapier.JointData.rope(max, a1, a2), rbA, rbB, true);
      raw(joint).jointSetLimits(joint.handle, 0, 0, max);
      if (min > 0) watch = { min, max, stiffness: ROD_STIFFNESS, damping: ROD_DAMPING, soft: false };
    }
    if (watch) {
      raw(joint).jointConfigureMotorModel(joint.handle, 0, watch.soft ? FORCE_BASED : ACCELERATION_BASED);
      let soft = softJoints.get(world);
      if (!soft) softJoints.set(world, (soft = new Map()));
      soft.set(joint, watch);
    }
  } else {
    let locked = 0;
    for (let axis = 0; axis < 6; axis++) if (axes.get(axis)?.mode === AxisMode.LOCKED) locked |= 1 << axis;
    const axisA = normalize(desc.axisA ?? { x: 1, y: 0, z: 0 });
    joint = world.createImpulseJoint(rapier.JointData.generic(a1, a2, new rapier.Vector3(axisA.x, axisA.y, axisA.z), locked), rbA, rbB, true);
    const f1 = jointFrame(desc.axisA, desc.perpAxisA);
    const f2 = jointFrame(desc.axisB ?? desc.axisA, desc.perpAxisB ?? (desc.axisB ? undefined : desc.perpAxisA));
    joint.setLocalFrame1(a1, new rapier.Quaternion(f1.x, f1.y, f1.z, f1.w));
    joint.setLocalFrame2(a2, new rapier.Quaternion(f2.x, f2.y, f2.z, f2.w));
    const soft: SoftAxis[] = [];
    for (let axis = 0; axis < 6; axis++) {
      const s = axes.get(axis);
      if (isSoft(s)) {
        // No hard limit: stepJoints springs it back when it's outside [min, max].
        soft.push({ axis, min: s!.minLimit ?? -UNLIMITED, max: s!.maxLimit ?? UNLIMITED, stiffness: s!.stiffness!, damping: s!.damping ?? 0, settings: s! });
        applyAxisMotor(joint, axis, s!); // inside the range, its own motor or friction
        continue;
      }
      if (s?.mode === AxisMode.LIMITED) {
        raw(joint).jointSetLimits(joint.handle, axis, s.minLimit ?? -UNLIMITED, s.maxLimit ?? UNLIMITED);
      }
      if (s) applyAxisMotor(joint, axis, s);
    }
    if (soft.length > 0) {
      let joints = softAxisJoints.get(world);
      if (!joints) softAxisJoints.set(world, (joints = new Map()));
      joints.set(joint, { axes: soft, f1, f2, outside: soft.map(() => false) });
    }
  }

  joint.setContactsEnabled(desc.collision === true);
  return joint;
}

/** Sets an axis's motor (or its friction, when no motor is on) on a built joint. */
export function applyAxisMotor(joint: RAPIER.ImpulseJoint, axis: number, s: JointAxisSettings): void {
  if (axis >= 6) return;
  const r = raw(joint);
  const h = joint.handle;
  const motor = s.motorType ?? MotorType.NONE;
  r.jointConfigureMotorModel(h, axis, ACCELERATION_BASED);
  if (motor === MotorType.VELOCITY) {
    r.jointConfigureMotorVelocity(h, axis, s.motorTarget ?? 0, VELOCITY_FACTOR);
    r.jointSetMotorMaxForce(h, axis, s.motorMaxForce ?? 0);
  } else if (motor === MotorType.POSITION) {
    r.jointConfigureMotorPosition(h, axis, s.motorTarget ?? 0, POSITION_STIFFNESS, POSITION_DAMPING);
    r.jointSetMotorMaxForce(h, axis, s.motorMaxForce ?? 0);
  } else if ((s.friction ?? 0) > 0) {
    r.jointConfigureMotorVelocity(h, axis, 0, VELOCITY_FACTOR);
    r.jointSetMotorMaxForce(h, axis, s.friction!);
  } else {
    r.jointConfigureMotor(h, axis, 0, 0, 0, 0);
    r.jointSetMotorMaxForce(h, axis, 0);
  }
}

/**
 * Whether changing this axis needs the joint rebuilt: modes (which axes are
 * locked) and distance limits are fixed when a Rapier joint is made.
 */
export function axisChangeNeedsRebuild(axis: number, change: JointAxisSettings, effective?: JointAxisSettings): boolean {
  if (change.mode !== undefined || change.stiffness !== undefined || change.damping !== undefined) return true;
  if (isSoft(effective) && axis !== DISTANCE_AXIS) return true; // a generic joint's soft axis is set up when it's made
  return axis === DISTANCE_AXIS && (change.minLimit !== undefined || change.maxLimit !== undefined);
}

/** Applies a limit or motor change to a built joint (when no rebuild is needed). */
export function applyAxisChange(joint: RAPIER.ImpulseJoint, axis: number, effective: JointAxisSettings): void {
  if (axis >= 6) return;
  if (effective.mode === AxisMode.LIMITED) {
    raw(joint).jointSetLimits(joint.handle, axis, effective.minLimit ?? -UNLIMITED, effective.maxLimit ?? UNLIMITED);
  }
  applyAxisMotor(joint, axis, effective);
}

/** Removes a joint made by createJoint. */
export function removeJoint(world: RAPIER.World, joint: RAPIER.ImpulseJoint): void {
  softJoints.get(world)?.delete(joint);
  softAxisJoints.get(world)?.delete(joint);
  world.removeImpulseJoint(joint, true);
}

/**
 * Before each world.step: springs act only outside [min, max] (Babylon's
 * SpringConstraint), with force stiffness × overshoot − damping × speed;
 * rods are pushed back out when shorter than their length.
 */
export function stepJoints(world: RAPIER.World): void {
  stepSoftAxes(world);
  const soft = softJoints.get(world);
  if (!soft || soft.size === 0) return;
  for (const [joint, s] of soft) {
    if (!joint.isValid()) {
      soft.delete(joint);
      continue;
    }
    const d = anchorDistance(joint);
    const r = raw(joint);
    if ((s.soft && d > s.max) || d < s.min) {
      r.jointConfigureMotor(joint.handle, 0, d > s.max ? s.max : s.min, 0, s.stiffness, s.damping);
      r.jointSetMotorMaxForce(joint.handle, 0, UNLIMITED);
    } else {
      r.jointConfigureMotor(joint.handle, 0, 0, 0, 0, 0);
      r.jointSetMotorMaxForce(joint.handle, 0, 0);
    }
  }
}

/**
 * Before each world.step: each soft axis of a generic joint, measured in
 * body A's joint frame, gets a spring (force-based: SI stiffness and damping)
 * to the limit it's past; inside [min, max], the axis's own motor or friction
 * (a spring outside the range replaces it there).
 */
function stepSoftAxes(world: RAPIER.World): void {
  const joints = softAxisJoints.get(world);
  if (!joints || joints.size === 0) return;
  for (const [joint, s] of joints) {
    if (!joint.isValid()) {
      joints.delete(joint);
      continue;
    }
    const at = jointCoordinates(joint, s.f1, s.f2);
    const r = raw(joint);
    s.axes.forEach((a, i) => {
      const v = at[a.axis]!;
      const outside = v > a.max || v < a.min;
      if (outside) {
        r.jointConfigureMotorModel(joint.handle, a.axis, FORCE_BASED);
        r.jointConfigureMotor(joint.handle, a.axis, v > a.max ? a.max : a.min, 0, a.stiffness, a.damping);
        r.jointSetMotorMaxForce(joint.handle, a.axis, UNLIMITED);
      } else if (s.outside[i]) {
        applyAxisMotor(joint, a.axis, a.settings); // back inside: its own motor or friction again
      }
      s.outside[i] = outside;
    });
  }
}

/**
 * Where a generic joint is on its six axes: body B's anchor from body A's,
 * along A's joint frame (linear X Y Z), and B's frame turned from A's
 * (angular X Y Z, each 2·asin of that part of the relative rotation, as
 * Rapier measures it for its motors).
 */
export function jointCoordinates(joint: RAPIER.ImpulseJoint, f1: Quat4, f2: Quat4): number[] {
  const b1 = joint.body1(), b2 = joint.body2();
  const q1 = multiplyQuat(b1.rotation(), f1);
  const q2 = multiplyQuat(b2.rotation(), f2);
  const p1 = worldPoint(b1, joint.anchor1());
  const p2 = worldPoint(b2, joint.anchor2());
  const d = rotateInverse(q1, { x: p2.x - p1.x, y: p2.y - p1.y, z: p2.z - p1.z });
  let rel = multiplyQuat({ x: -q1.x, y: -q1.y, z: -q1.z, w: q1.w }, q2);
  if (rel.w < 0) rel = { x: -rel.x, y: -rel.y, z: -rel.z, w: -rel.w };
  const angle = (v: number) => 2 * Math.asin(Math.max(-1, Math.min(1, v)));
  return [d.x, d.y, d.z, angle(rel.x), angle(rel.y), angle(rel.z)];
}

function worldPoint(rb: RAPIER.RigidBody, local: Vec3): Vec3 {
  const t = rb.translation();
  const q = rb.rotation();
  // v' = v + 2w(q×v) + 2 q×(q×v)
  const cx = q.y * local.z - q.z * local.y, cy = q.z * local.x - q.x * local.z, cz = q.x * local.y - q.y * local.x;
  return {
    x: t.x + local.x + 2 * (q.w * cx + q.y * cz - q.z * cy),
    y: t.y + local.y + 2 * (q.w * cy + q.z * cx - q.x * cz),
    z: t.z + local.z + 2 * (q.w * cz + q.x * cy - q.y * cx),
  };
}

function anchorDistance(joint: RAPIER.ImpulseJoint): number {
  const p1 = worldPoint(joint.body1(), joint.anchor1());
  const p2 = worldPoint(joint.body2(), joint.anchor2());
  return Math.hypot(p2.x - p1.x, p2.y - p1.y, p2.z - p1.z);
}

/**
 * A constraint's joint and everything needed to rebuild it: Rapier fixes some
 * settings (locked axes, distance limits) when a joint is made, and has no
 * way to disable a joint, so those changes rebuild it. Used by the client
 * plugin, the networked client's remote joints and the server.
 */
export class ManagedJoint {
  joint: RAPIER.ImpulseJoint | null = null;
  enabled = true;
  collisionsEnabled: boolean;

  constructor(
    private readonly rapier: typeof RAPIER,
    private readonly world: RAPIER.World,
    readonly descriptor: ConstraintDescriptor,
    private readonly rbA: RAPIER.RigidBody,
    private readonly rbB: RAPIER.RigidBody,
    /** Per-axis settings made after creation; kept across rebuilds. */
    readonly overrides: JointAxes = new Map(),
  ) {
    this.collisionsEnabled = descriptor.collision === true;
    this.build();
  }

  private build(): void {
    this.removeJoint();
    if (!this.enabled || !this.rbA.isValid() || !this.rbB.isValid()) return;
    this.joint = createJoint(this.rapier, this.world, this.descriptor, this.rbA, this.rbB, this.overrides);
    this.joint.setContactsEnabled(this.collisionsEnabled);
  }

  private removeJoint(): void {
    if (this.joint) {
      if (this.joint.isValid()) removeJoint(this.world, this.joint);
      else {
        softJoints.get(this.world)?.delete(this.joint);
        softAxisJoints.get(this.world)?.delete(this.joint);
      }
    }
    this.joint = null;
  }

  setEnabled(enabled: boolean): void {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    if (enabled) this.build();
    else this.removeJoint();
  }

  setCollisionsEnabled(enabled: boolean): void {
    this.collisionsEnabled = enabled;
    if (this.joint?.isValid()) this.joint.setContactsEnabled(enabled);
  }

  /** Changes one axis (mode, limits, motor, friction); undefined fields are left as they are. */
  setAxis(axis: number, change: JointAxisSettings): void {
    const current = this.overrides.get(axis) ?? {};
    for (const [k, v] of Object.entries(change)) if (v !== undefined) (current as Record<string, unknown>)[k] = v;
    this.overrides.set(axis, current);
    if (!this.joint?.isValid()) return;
    const effective = effectiveJointAxes(this.descriptor, this.overrides).get(axis) ?? {};
    if (axisChangeNeedsRebuild(axis, change, effective)) this.build();
    else applyAxisChange(this.joint, axis, effective);
  }

  /** Applies a networked constraint update. */
  applyUpdates(updates: ConstraintUpdates): void {
    if (updates.enabled !== undefined) this.setEnabled(updates.enabled);
    if (updates.collisionsEnabled !== undefined) this.setCollisionsEnabled(updates.collisionsEnabled);
    for (const u of updates.axisUpdates ?? []) {
      const { axis, ...change } = u;
      this.setAxis(axis, change);
    }
  }

  /** Removes the joint for good. */
  remove(): void {
    this.removeJoint();
    this.enabled = false;
  }
}
