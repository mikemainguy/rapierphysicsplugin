import { MeshBuilder, VertexBuffer, Color3, PhysicsAggregate, PhysicsShapeType } from '@babylonjs/core';
import { standardMaterial } from '../util.js';
import { ALL_MODES } from './types.js';
import type { DemoScene } from './types.js';

const SIZE = 20;
const SUBDIVISIONS = 32;
const EDGE_HEIGHT = 2.0;
const EDGE_FALLOFF = 0.15;

/** Rolling heightfield ground, 20 × 20 m, with raised edges that keep bodies in. */
export const groundScene: DemoScene = {
  id: 'ground',
  modes: ALL_MODES,
  serverBodyId: 'ground',
  create({ scene, protectedNames }) {
    const ground = MeshBuilder.CreateGround('ground', { width: SIZE, height: SIZE, subdivisions: SUBDIVISIONS, updatable: true }, scene);

    const positions = ground.getVerticesData(VertexBuffer.PositionKind);
    if (positions) {
      const half = SIZE / 2;
      for (let i = 0; i < positions.length; i += 3) {
        const x = positions[i];
        const z = positions[i + 2];
        let y = 0;
        y += 0.3 * Math.sin(x * 0.8) * Math.cos(z * 0.6);
        y += 0.2 * Math.sin(x * 1.5 + 1.0) * Math.sin(z * 1.2 + 0.5);
        y += 0.15 * Math.cos(x * 0.4 + z * 0.7);
        const edgeX = Math.max(0, (Math.abs(x) / half - (1 - EDGE_FALLOFF)) / EDGE_FALLOFF);
        const edgeZ = Math.max(0, (Math.abs(z) / half - (1 - EDGE_FALLOFF)) / EDGE_FALLOFF);
        const edge = Math.max(edgeX, edgeZ);
        y += EDGE_HEIGHT * edge * edge;
        positions[i + 1] = y;
      }
      ground.updateVerticesData(VertexBuffer.PositionKind, positions);
      ground.createNormals(true);
    }

    ground.material = standardMaterial('groundMat', scene, new Color3(0.35, 0.5, 0.3), new Color3(0.2, 0.2, 0.2));

    const agg = new PhysicsAggregate(ground, PhysicsShapeType.HEIGHTFIELD, {
      mass: 0,
      friction: 0.8,
      restitution: 0.3,
      groundMesh: ground,
    } as any, scene);
    protectedNames.add('ground');

    return {
      dispose() {
        agg.dispose();
        ground.dispose();
      },
    };
  },
};
