import type { BodyState, RoomSnapshot, ClientInput, Vec3, Quat } from '@rapierphysicsplugin/shared';
import {
  RECONCILIATION_THRESHOLD,
  POSITION_LERP_SPEED,
  ROTATION_SLERP_SPEED,
  lerpVec3,
  slerpQuat,
} from '@rapierphysicsplugin/shared';
import { Interpolator } from './interpolator.js';

export interface ReconciliationResult {
  /** Bodies that the local client controls — apply corrections */
  localCorrections: Map<string, BodyState>;
  /** Bodies controlled by remote players — use interpolated states */
  remoteStates: Map<string, BodyState>;
}

export class StateReconciler {
  private interpolator: Interpolator;
  private localBodyIds: Set<string> = new Set();
  private pendingInputs: ClientInput[] = [];
  private lastServerTick = 0;
  private _reconciliationThreshold: number;

  constructor(interpolator?: Interpolator, reconciliationThreshold?: number) {
    this.interpolator = interpolator ?? new Interpolator();
    this._reconciliationThreshold = reconciliationThreshold ?? RECONCILIATION_THRESHOLD;
  }

  get reconciliationThreshold(): number {
    return this._reconciliationThreshold;
  }

  setLocalBodies(bodyIds: string[]): void {
    this.localBodyIds = new Set(bodyIds);
  }

  addLocalBody(bodyId: string): void {
    this.localBodyIds.add(bodyId);
  }

  removeLocalBody(bodyId: string): void {
    this.localBodyIds.delete(bodyId);
  }

  addPendingInput(input: ClientInput): void {
    this.pendingInputs.push(input);
  }

  processServerState(snapshot: RoomSnapshot): ReconciliationResult {
    const result: ReconciliationResult = {
      localCorrections: new Map(),
      remoteStates: new Map(),
    };

    this.lastServerTick = snapshot.tick;

    // Discard inputs that the server has already processed
    this.pendingInputs = this.pendingInputs.filter(
      input => input.tick > snapshot.tick
    );

    for (const body of snapshot.bodies) {
      if (this.localBodyIds.has(body.id)) {
        // Local body — check if correction needed
        result.localCorrections.set(body.id, body);
      } else {
        // Remote body — feed to interpolator (render loop queries at proper render time)
        this.interpolator.addSnapshot(body.id, body, snapshot.timestamp);
      }
    }

    return result;
  }

  getInterpolatedRemoteState(bodyId: string, currentTime: number): BodyState | null {
    return this.interpolator.getInterpolatedState(bodyId, currentTime);
  }

  getPendingInputs(): ClientInput[] {
    return this.pendingInputs;
  }

  get lastProcessedServerTick(): number {
    return this.lastServerTick;
  }

  getInterpolator(): Interpolator {
    return this.interpolator;
  }

  clear(): void {
    this.localBodyIds.clear();
    this.pendingInputs = [];
    this.interpolator.clear();
    this.lastServerTick = 0;
  }
}

export function needsCorrection(predicted: BodyState, authoritative: BodyState, threshold?: number): boolean {
  const t = threshold ?? RECONCILIATION_THRESHOLD;
  const dx = predicted.position.x - authoritative.position.x;
  const dy = predicted.position.y - authoritative.position.y;
  const dz = predicted.position.z - authoritative.position.z;
  const distSq = dx * dx + dy * dy + dz * dz;
  return distSq > t * t;
}

export function blendBodyState(current: BodyState, target: BodyState): BodyState {
  return {
    id: current.id,
    position: lerpVec3(current.position, target.position, POSITION_LERP_SPEED),
    rotation: slerpQuat(current.rotation, target.rotation, ROTATION_SLERP_SPEED),
    linVel: target.linVel,
    angVel: target.angVel,
  };
}
