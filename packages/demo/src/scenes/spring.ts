import { MeshBuilder, Color3, Vector3, PBRMaterial, PhysicsAggregate, PhysicsShapeType, SpringConstraint } from '@babylonjs/core';
import type { Scene } from '@babylonjs/core';
import { ALL_MODES } from './types.js';
import type { DemoScene } from './types.js';

function metal(name: string, scene: Scene, color: Color3, metallic: number, roughness: number, microSurface: number): PBRMaterial {
  const mat = new PBRMaterial(name, scene);
  mat.albedoColor = color;
  mat.metallic = metallic;
  mat.roughness = roughness;
  mat.microSurface = microSurface;
  return mat;
}

/** A ball on a spring (stiffness 5, damping 2, length 1–5 m) under a fixed sphere. */
export const springScene: DemoScene = {
  id: 'spring',
  modes: ALL_MODES,
  serverBodyId: 'springAnchor',
  create({ scene, protectedNames }) {
    const anchorMesh = MeshBuilder.CreateSphere('springAnchor', { diameter: 1 }, scene);
    anchorMesh.material = metal('springAnchorMat', scene, new Color3(0.8, 0.85, 0.9), 1, 0.05, 0.95);
    anchorMesh.position.set(5, 5, 0);
    const anchorAgg = new PhysicsAggregate(anchorMesh, PhysicsShapeType.SPHERE, { mass: 0, friction: 0.5, restitution: 0.3 }, scene);

    const ballMesh = MeshBuilder.CreateSphere('springBall', { diameter: 1 }, scene);
    ballMesh.material = metal('springBallMat', scene, new Color3(1, 0.85, 0.2), 0.9, 0.35, 0.85);
    ballMesh.position.set(5, 5, 3);
    const ballAgg = new PhysicsAggregate(ballMesh, PhysicsShapeType.SPHERE, { mass: 1, friction: 0.5, restitution: 0.3 }, scene);

    const spring = new SpringConstraint(
      new Vector3(0, 0, 0),
      new Vector3(0, 0, 0),
      new Vector3(0, 1, 0),
      new Vector3(0, 1, 0),
      1, // min distance
      5, // max distance
      5, // stiffness
      2, // damping
      scene,
    );
    anchorAgg.body.addConstraint(ballAgg.body, spring);
    protectedNames.add('springAnchor').add('springBall');

    return {
      dispose() {
        spring.dispose();
        anchorAgg.dispose();
        anchorMesh.dispose();
        ballAgg.dispose();
        ballMesh.dispose();
      },
    };
  },
};
