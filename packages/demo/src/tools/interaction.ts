import { Vector3, Quaternion, PhysicsShapeSphere, ShapeCastResult, PhysicsEventType } from '@babylonjs/core';
import type { Mesh, IPhysicsCollisionEvent } from '@babylonjs/core';
import type { ShapeDescriptor } from '@rapierphysicsplugin/shared';
import type { DemoContext } from '../context.js';
import { highlightMesh } from '../util.js';

/** Left-click lifts a body (impulse); right-click removes it, unless it belongs to a scene. */
export function setUpPointer({ scene, protectedNames }: DemoContext): void {
  scene.onPointerDown = (evt, pick) => {
    if (!pick?.hit || !pick.pickedMesh) return;
    const mesh = pick.pickedMesh as Mesh;
    if (!mesh.physicsBody) return;
    if (evt.button === 0) {
      mesh.physicsBody.applyImpulse(new Vector3(0, 4, 0), pick.pickedPoint ?? mesh.position);
    } else if (evt.button === 2) {
      if (protectedNames.has(mesh.name)) return;
      mesh.physicsBody.dispose();
    }
  };
}

/** Counts collision events for the overlay. */
export function setUpCollisionCounter({ enginePlugin, stats }: DemoContext): void {
  enginePlugin.onCollisionObservable.add((event: IPhysicsCollisionEvent) => {
    if (event.type === PhysicsEventType.COLLISION_STARTED) stats.collisionsStarted++;
    else if (event.type === PhysicsEventType.COLLISION_CONTINUED) stats.collisionsContinued++;
  });
}

/** Shape Cast: sweeps a 0.5 m sphere from y = 15 down to y = -5 and highlights what it hits. */
export function setUpShapeCast({ scene, rapier, enginePlugin, stats }: DemoContext): void {
  const queryButton = document.getElementById('queryButton') as HTMLButtonElement;
  queryButton.addEventListener('click', async () => {
    queryButton.disabled = true;
    try {
      if (rapier) {
        // One async call for both local and networked.
        const shape: ShapeDescriptor = { type: 'sphere', params: { radius: 0.5 } };
        const result = await rapier.shapeCastAsync(shape, { x: 0, y: 15, z: 0 }, { x: 0, y: -5, z: 0 }, { x: 0, y: 0, z: 0, w: 1 });
        if (result.hit) {
          stats.lastQuery = `hit ${result.hitBodyId ?? '?'} f=${result.fraction?.toFixed(3)}`;
          if (result.hitBody) highlightMesh(result.hitBody.transformNode as Mesh);
        } else {
          stats.lastQuery = 'no hit';
        }
      } else {
        // Havok: Babylon's synchronous shape cast.
        const castShape = new PhysicsShapeSphere(new Vector3(0, 0, 0), 0.5, scene);
        const inputResult = new ShapeCastResult();
        const hitResult = new ShapeCastResult();
        (enginePlugin as any).shapeCast(
          { shape: castShape, rotation: Quaternion.Identity(), startPosition: new Vector3(0, 15, 0), endPosition: new Vector3(0, -5, 0) },
          inputResult,
          hitResult,
        );
        if (hitResult.hasHit) {
          const hitMesh = hitResult.body?.transformNode as Mesh;
          stats.lastQuery = `hit ${hitMesh?.name ?? '?'} f=${hitResult.hitFraction.toFixed(3)}`;
          if (hitMesh) highlightMesh(hitMesh);
        } else {
          stats.lastQuery = 'no hit';
        }
        castShape.dispose();
      }
    } catch (e) {
      stats.lastQuery = `error: ${e}`;
    } finally {
      queryButton.disabled = false;
    }
  });
}

/** Spin All: a 10 N·m torque about y on every body that isn't part of a scene. */
export function setUpSpinAll({ scene, networked, enginePlugin, protectedNames }: DemoContext): void {
  document.getElementById('spinButton')!.addEventListener('click', () => {
    const torque = new Vector3(0, 10, 0);
    if (networked) {
      for (const [body, id] of networked.bodyToId) {
        if (!protectedNames.has(id)) networked.applyTorque(body, torque);
      }
    } else {
      for (const mesh of scene.meshes) {
        const body = mesh.physicsBody;
        if (body && !protectedNames.has(mesh.name)) enginePlugin.applyTorque(body, torque);
      }
    }
  });
}
