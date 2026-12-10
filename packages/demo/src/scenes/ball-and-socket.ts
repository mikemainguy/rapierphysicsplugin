import { MeshBuilder, Color3, Vector3, PhysicsAggregate, PhysicsShapeType, BallAndSocketConstraint } from '@babylonjs/core';
import { standardMaterial } from '../util.js';
import { ALL_MODES } from './types.js';
import type { DemoScene } from './types.js';

/** A box swinging on a ball-and-socket joint from a fixed block. */
export const ballAndSocketScene: DemoScene = {
  id: 'ball-and-socket',
  modes: ALL_MODES,
  serverBodyId: 'static',
  create({ scene, protectedNames }) {
    const anchorMesh = MeshBuilder.CreateBox('static', { width: 1, height: 1, depth: 1 }, scene);
    anchorMesh.material = standardMaterial('staticMat', scene, new Color3(0.4, 0.4, 1), new Color3(0.3, 0.3, 1));
    anchorMesh.position.set(0, 5, 0);
    const anchorAgg = new PhysicsAggregate(anchorMesh, PhysicsShapeType.BOX, { mass: 0, friction: 0.8, restitution: 0.3 }, scene);

    const swingMesh = MeshBuilder.CreateBox('constrained', { width: 1, height: 1, depth: 1 }, scene);
    swingMesh.material = standardMaterial('constrainedMat', scene, new Color3(1, 0.4, 0.4), new Color3(0.3, 0.3, 1));
    swingMesh.position.set(3, 5, 0);
    const swingAgg = new PhysicsAggregate(swingMesh, PhysicsShapeType.BOX, { mass: 1, friction: 0.5, restitution: 0.3 }, scene);

    const constraint = new BallAndSocketConstraint(
      new Vector3(0, 0, 0),
      new Vector3(-3, 0, 0),
      new Vector3(0, 1, 0),
      new Vector3(0, 1, 0),
      scene,
    );
    anchorAgg.body.addConstraint(swingAgg.body, constraint);
    protectedNames.add('static').add('constrained');

    return {
      dispose() {
        constraint.dispose();
        anchorAgg.dispose();
        anchorMesh.dispose();
        swingAgg.dispose();
        swingMesh.dispose();
      },
    };
  },
};
