import type {
  IPhysicsEnginePluginV2,
  PhysicsBody,
} from '@babylonjs/core';
import type {
  Vec3,
  Quat,
  ShapeDescriptor,
  ShapeCastResponse,
  ShapeProximityResponse,
  PointProximityResponse,
  CollisionEventData,
} from '@rapierphysicsplugin/shared';

/**
 * Portable Rapier physics plugin interface.
 *
 * Code written against this interface works unchanged whether backed by
 * `RapierPlugin` (local) or `NetworkedRapierPlugin` (server-authoritative).
 */
export interface IRapierPhysicsPlugin extends IPhysicsEnginePluginV2 {
  // --- Body ID tracking ---
  readonly bodyToId: Map<PhysicsBody, string>;
  registerBodyId(bodyId: string, body: PhysicsBody): void;
  unregisterBodyId(bodyId: string): void;
  getBodyId(body: PhysicsBody): string | undefined;
  getBodyById(id: string): PhysicsBody | undefined;

  // --- Async queries ---
  shapeCastAsync(
    shape: ShapeDescriptor, startPosition: Vec3, endPosition: Vec3,
    rotation: Quat, ignoreBodyId?: string,
  ): Promise<ShapeCastResponse & { hitBody?: PhysicsBody }>;

  shapeProximityAsync(
    shape: ShapeDescriptor, position: Vec3, rotation: Quat,
    maxDistance: number, ignoreBodyId?: string,
  ): Promise<ShapeProximityResponse & { hitBody?: PhysicsBody }>;

  pointProximityAsync(
    position: Vec3, maxDistance: number, ignoreBodyId?: string,
  ): Promise<PointProximityResponse & { hitBody?: PhysicsBody }>;

  // --- Lifecycle ---
  startSimulation(): void;
  readonly simulationRunning: boolean;
  onSimulationReset(callback: () => void): void;

  // --- Diagnostics ---
  readonly totalBodyCount: number;
  getClientId(): string | null;
  readonly bytesSent: number;
  readonly bytesReceived: number;

  // --- Collision event injection ---
  injectCollisionEvents(events: CollisionEventData[]): void;
}
