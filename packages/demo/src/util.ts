import { PBRMaterial, StandardMaterial, Color3, PhysicsEventType } from '@babylonjs/core';
import type { Mesh, PhysicsAggregate, Scene, IPhysicsCollisionEvent } from '@babylonjs/core';

const FLASH_COLOR = new Color3(1, 1, 0.2);
const FLASH_DURATION_MS = 150;

/** Sets a mesh's colour for a while, then restores it (Standard and PBR materials). */
function tint(mesh: Mesh, color: Color3, ms: number): void {
  const mat = mesh?.material;
  if (mat instanceof PBRMaterial) {
    const orig = mat.albedoColor.clone();
    mat.albedoColor = color;
    setTimeout(() => { try { mat.albedoColor = orig; } catch { /* disposed */ } }, ms);
  } else if (mat instanceof StandardMaterial) {
    const orig = mat.diffuseColor.clone();
    mat.diffuseColor = color;
    setTimeout(() => { try { mat.diffuseColor = orig; } catch { /* disposed */ } }, ms);
  }
}

/** Enables Babylon collision callbacks on a body and flashes its mesh when a collision starts. */
export function enableCollisionFlash(agg: PhysicsAggregate, mesh: Mesh): void {
  const body = agg.body;
  body.setCollisionCallbackEnabled(true);
  body.setCollisionEndedCallbackEnabled(true);
  body.getCollisionObservable().add((event: IPhysicsCollisionEvent) => {
    if (event.type === PhysicsEventType.COLLISION_STARTED) tint(mesh, FLASH_COLOR, FLASH_DURATION_MS);
  });
}

/** Highlights a mesh magenta for 500 ms (shape cast hits). */
export function highlightMesh(mesh: Mesh): void {
  tint(mesh, new Color3(1, 0, 1), 500);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

export function standardMaterial(name: string, scene: Scene, diffuse: Color3, specular = new Color3(0.3, 0.3, 0.3)): StandardMaterial {
  const mat = new StandardMaterial(name, scene);
  mat.diffuseColor = diffuse;
  mat.specularColor = specular;
  return mat;
}
