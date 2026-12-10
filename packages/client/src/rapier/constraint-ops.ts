import { PhysicsConstraintType } from '@babylonjs/core';
import type {
  PhysicsBody,
  PhysicsConstraint,
  PhysicsConstraintAxis,
  PhysicsConstraintAxisLimitMode,
  PhysicsConstraintMotorType,
  ConstrainedBodyPair,
  Nullable,
} from '@babylonjs/core';
import type { ConstraintDescriptor } from '@rapierphysicsplugin/shared';
import { ManagedJoint } from '@rapierphysicsplugin/shared';
import type { RapierPluginState, AxisConfig } from './types.js';
import { v3toVec } from './types.js';
import { getInstanceRigidBody } from './body-ops.js';

function wireType(type: PhysicsConstraintType): ConstraintDescriptor['type'] {
  switch (type) {
    case PhysicsConstraintType.DISTANCE: return 'distance';
    case PhysicsConstraintType.HINGE: return 'hinge';
    case PhysicsConstraintType.SLIDER: return 'slider';
    case PhysicsConstraintType.LOCK: return 'lock';
    case PhysicsConstraintType.PRISMATIC: return 'prismatic';
    case PhysicsConstraintType.SIX_DOF: return 'six_dof';
    default: return 'ball_and_socket';
  }
}

/** A Babylon constraint as a wire descriptor (also what the local joint is built from). */
export function buildConstraintDescriptor(constraint: PhysicsConstraint): ConstraintDescriptor {
  const opts = (constraint as any)._options ?? {};
  const type = wireType((constraint as any)._type as PhysicsConstraintType);
  const limits = (constraint as any).limits as ConstraintDescriptor['limits'] | undefined;

  return {
    id: '',
    bodyIdA: '',
    bodyIdB: '',
    type,
    pivotA: opts.pivotA ? v3toVec(opts.pivotA) : undefined,
    pivotB: opts.pivotB ? v3toVec(opts.pivotB) : undefined,
    axisA: opts.axisA ? v3toVec(opts.axisA) : undefined,
    axisB: opts.axisB ? v3toVec(opts.axisB) : undefined,
    perpAxisA: opts.perpAxisA ? v3toVec(opts.perpAxisA) : undefined,
    perpAxisB: opts.perpAxisB ? v3toVec(opts.perpAxisB) : undefined,
    maxDistance: opts.maxDistance,
    collision: opts.collision,
    limits: type === 'six_dof' && limits
      ? limits.map((l) => ({ axis: l.axis, minLimit: l.minLimit, maxLimit: l.maxLimit, stiffness: l.stiffness, damping: l.damping }))
      : undefined,
  };
}

/** The constraint's joint, if it has been added to two bodies. */
function managed(state: RapierPluginState, constraint: PhysicsConstraint): ManagedJoint | undefined {
  return state.constraintToJoint.get(constraint);
}

/** Per-axis settings made through setAxis*, kept across joint rebuilds (and set before the joint exists). */
function axisOverrides(state: RapierPluginState, constraint: PhysicsConstraint): Map<number, AxisConfig> {
  let axes = state.constraintAxisState.get(constraint);
  if (!axes) {
    axes = new Map();
    state.constraintAxisState.set(constraint, axes);
  }
  return axes;
}

export function initConstraint(
  state: RapierPluginState,
  constraint: PhysicsConstraint,
  body: PhysicsBody,
  childBody: PhysicsBody,
  instanceIndex?: number,
  childInstanceIndex?: number,
): void {
  if (state.constraintToJoint.has(constraint)) return;

  const rbA = getInstanceRigidBody(state, body, instanceIndex);
  const rbB = getInstanceRigidBody(state, childBody, childInstanceIndex);
  if (!rbA || !rbB) return;

  const joint = new ManagedJoint(state.rapier, state.world, buildConstraintDescriptor(constraint), rbA, rbB, axisOverrides(state, constraint));
  state.constraintToJoint.set(constraint, joint);
  state.constraintBodies.set(constraint, { body, childBody });
}

export function disposeConstraint(state: RapierPluginState, constraint: PhysicsConstraint): void {
  managed(state, constraint)?.remove();
  state.constraintToJoint.delete(constraint);
  state.constraintBodies.delete(constraint);
  state.constraintAxisState.delete(constraint);
  state.constraintDescriptors.delete(constraint);
}

export function setEnabled(state: RapierPluginState, constraint: PhysicsConstraint, isEnabled: boolean): void {
  managed(state, constraint)?.setEnabled(isEnabled);
}

export function getEnabled(state: RapierPluginState, constraint: PhysicsConstraint): boolean {
  return managed(state, constraint)?.enabled ?? true;
}

export function setCollisionsEnabled(state: RapierPluginState, constraint: PhysicsConstraint, isEnabled: boolean): void {
  managed(state, constraint)?.setCollisionsEnabled(isEnabled);
}

export function getCollisionsEnabled(state: RapierPluginState, constraint: PhysicsConstraint): boolean {
  const joint = managed(state, constraint);
  return joint ? joint.collisionsEnabled : (constraint as any)._options?.collision === true;
}

/** Changes one axis: on the joint if there is one, else remembered for when it is made. */
function setAxis(state: RapierPluginState, constraint: PhysicsConstraint, axis: PhysicsConstraintAxis, change: AxisConfig): void {
  const joint = managed(state, constraint);
  if (joint) {
    joint.setAxis(axis, change);
  } else {
    const axes = axisOverrides(state, constraint);
    axes.set(axis, { ...axes.get(axis), ...change });
  }
}

function getAxis(state: RapierPluginState, constraint: PhysicsConstraint, axis: PhysicsConstraintAxis): AxisConfig | undefined {
  return state.constraintAxisState.get(constraint)?.get(axis);
}

export function setAxisFriction(state: RapierPluginState, constraint: PhysicsConstraint, axis: PhysicsConstraintAxis, friction: number): void {
  setAxis(state, constraint, axis, { friction });
}

export function getAxisFriction(state: RapierPluginState, constraint: PhysicsConstraint, axis: PhysicsConstraintAxis): Nullable<number> {
  return getAxis(state, constraint, axis)?.friction ?? null;
}

export function setAxisMode(state: RapierPluginState, constraint: PhysicsConstraint, axis: PhysicsConstraintAxis, limitMode: PhysicsConstraintAxisLimitMode): void {
  setAxis(state, constraint, axis, { mode: limitMode });
}

export function getAxisMode(state: RapierPluginState, constraint: PhysicsConstraint, axis: PhysicsConstraintAxis): Nullable<PhysicsConstraintAxisLimitMode> {
  return getAxis(state, constraint, axis)?.mode ?? null;
}

export function setAxisMinLimit(state: RapierPluginState, constraint: PhysicsConstraint, axis: PhysicsConstraintAxis, minLimit: number): void {
  setAxis(state, constraint, axis, { minLimit });
}

export function getAxisMinLimit(state: RapierPluginState, constraint: PhysicsConstraint, axis: PhysicsConstraintAxis): Nullable<number> {
  return getAxis(state, constraint, axis)?.minLimit ?? null;
}

export function setAxisMaxLimit(state: RapierPluginState, constraint: PhysicsConstraint, axis: PhysicsConstraintAxis, limit: number): void {
  setAxis(state, constraint, axis, { maxLimit: limit });
}

export function getAxisMaxLimit(state: RapierPluginState, constraint: PhysicsConstraint, axis: PhysicsConstraintAxis): Nullable<number> {
  return getAxis(state, constraint, axis)?.maxLimit ?? null;
}

export function setAxisMotorType(state: RapierPluginState, constraint: PhysicsConstraint, axis: PhysicsConstraintAxis, motorType: PhysicsConstraintMotorType): void {
  setAxis(state, constraint, axis, { motorType });
}

export function getAxisMotorType(state: RapierPluginState, constraint: PhysicsConstraint, axis: PhysicsConstraintAxis): Nullable<PhysicsConstraintMotorType> {
  return getAxis(state, constraint, axis)?.motorType ?? null;
}

export function setAxisMotorTarget(state: RapierPluginState, constraint: PhysicsConstraint, axis: PhysicsConstraintAxis, target: number): void {
  setAxis(state, constraint, axis, { motorTarget: target });
}

export function getAxisMotorTarget(state: RapierPluginState, constraint: PhysicsConstraint, axis: PhysicsConstraintAxis): Nullable<number> {
  return getAxis(state, constraint, axis)?.motorTarget ?? null;
}

export function setAxisMotorMaxForce(state: RapierPluginState, constraint: PhysicsConstraint, axis: PhysicsConstraintAxis, maxForce: number): void {
  setAxis(state, constraint, axis, { motorMaxForce: maxForce });
}

export function getAxisMotorMaxForce(state: RapierPluginState, constraint: PhysicsConstraint, axis: PhysicsConstraintAxis): Nullable<number> {
  return getAxis(state, constraint, axis)?.motorMaxForce ?? null;
}

export function getBodiesUsingConstraint(state: RapierPluginState, constraint: PhysicsConstraint): ConstrainedBodyPair[] {
  const pair = state.constraintBodies.get(constraint);
  if (!pair) return [];
  return [{
    parentBody: pair.body,
    parentBodyIndex: 0,
    childBody: pair.childBody,
    childBodyIndex: 0,
  }];
}
