import type RAPIER from '@dimforge/rapier3d-compat';
import type { Logger } from '../logger.js';

export interface CharacterControllerEntry {
  controller: RAPIER.KinematicCharacterController;
  colliderHandle: number;
  /** Last position reported for this character; the next report's delta from it is the intended movement. */
  lastTarget: { x: number; y: number; z: number };
  /** Gap between reported and actual position above which the character is teleported. */
  snapDistance: number;
}

export interface PhysicsWorldContext {
  rapier: typeof RAPIER;
  world: RAPIER.World;
  bodyMap: Map<string, RAPIER.RigidBody>;
  colliderMap: Map<string, RAPIER.Collider[]>;
  colliderHandleToBodyId: Map<number, string>;
  constraintMap: Map<string, RAPIER.ImpulseJoint>;
  activeCollisionPairs: Set<string>;
  eventQueue: RAPIER.EventQueue;
  characterControllerMap: Map<string, CharacterControllerEntry>;
  logger: Logger;
}
