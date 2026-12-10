import { MeshBuilder, PBRMaterial, Color3, Vector3, PhysicsAggregate, PhysicsShapeType } from '@babylonjs/core';
import type { Mesh } from '@babylonjs/core';
import type { DemoContext } from '../context.js';
import { SPAWN_LOCATIONS } from '../spawn-locations.js';
import { enableCollisionFlash, standardMaterial } from '../util.js';

const BODY = { mass: 1, friction: 0.5, restitution: 0.3 };

function count(id: string): number {
  return Math.max(0, parseInt((document.getElementById(id) as HTMLInputElement).value) || 0);
}

/** The Spawn button: drops the numbers of boxes, spheres, capsules, cylinders and cones set in the panel. */
export function setUpSpawning({ scene }: DemoContext): void {
  let spawnIndex = 0;
  const nextPos = () => {
    const [x, y, z] = SPAWN_LOCATIONS[spawnIndex % SPAWN_LOCATIONS.length];
    spawnIndex++;
    return new Vector3(x, y, z);
  };

  document.getElementById('spawnButton')!.addEventListener('click', () => {
    const ts = Date.now();

    for (let i = 0; i < count('spawnBoxes'); i++) {
      const id = `box-${ts}-${i}`;
      const mesh = MeshBuilder.CreateBox(id, { width: 1, height: 1, depth: 1 }, scene);
      mesh.material = standardMaterial(`${id}Mat`, scene, new Color3(Math.random(), Math.random(), 0.2));
      mesh.position = nextPos();
      enableCollisionFlash(new PhysicsAggregate(mesh, PhysicsShapeType.BOX, BODY, scene), mesh);
    }

    for (let i = 0; i < count('spawnSpheres'); i++) {
      const id = `sphere-${ts}-${i}`;
      const mesh = MeshBuilder.CreateSphere(id, { diameter: 1 }, scene);
      const mat = new PBRMaterial(`${id}Mat`, scene);
      mat.albedoColor = new Color3(0.2, 0.7, 0.9);
      mat.metallic = 0.3 + Math.random() * 0.7;
      mat.roughness = 0.05 + Math.random() * 0.55;
      mat.microSurface = 0.9;
      mesh.material = mat;
      mesh.position = nextPos();
      enableCollisionFlash(new PhysicsAggregate(mesh, PhysicsShapeType.SPHERE, BODY, scene), mesh);
    }

    for (let i = 0; i < count('spawnCapsules'); i++) {
      const id = `capsule-${ts}-${i}`;
      const mesh = MeshBuilder.CreateCapsule(id, { height: 1.6, radius: 0.3 }, scene);
      mesh.material = standardMaterial(`${id}Mat`, scene, new Color3(0.2, 0.9, 0.3));
      mesh.position = nextPos();
      const agg = new PhysicsAggregate(mesh, PhysicsShapeType.CAPSULE, {
        ...BODY, pointA: new Vector3(0, -0.5, 0), pointB: new Vector3(0, 0.5, 0), radius: 0.3,
      }, scene);
      enableCollisionFlash(agg, mesh);
    }

    for (let i = 0; i < count('spawnCylinders'); i++) {
      const id = `cylinder-${ts}-${i}`;
      const mesh = MeshBuilder.CreateCylinder(id, { height: 1.2, diameter: 0.8 }, scene);
      mesh.material = standardMaterial(`${id}Mat`, scene, new Color3(0.9, 0.6, 0.1));
      mesh.position = nextPos();
      const agg = new PhysicsAggregate(mesh, PhysicsShapeType.CYLINDER, {
        ...BODY, pointA: new Vector3(0, -0.6, 0), pointB: new Vector3(0, 0.6, 0), radius: 0.4,
      }, scene);
      enableCollisionFlash(agg, mesh);
    }

    // Cones: one mesh and instances of it, each a convex hull.
    const cones = count('spawnCones');
    if (cones > 0) {
      const coneId = `cones-${ts}`;
      const source = MeshBuilder.CreateCylinder(coneId, { height: 1.2, diameterTop: 0, diameterBottom: 0.8, tessellation: 16 }, scene);
      source.material = standardMaterial(`${coneId}Mat`, scene, new Color3(0.8, 0.2, 0.8));
      source.position = nextPos();
      enableCollisionFlash(new PhysicsAggregate(source, PhysicsShapeType.CONVEX_HULL, BODY, scene), source);
      for (let i = 1; i < cones; i++) {
        const inst = source.createInstance(`${coneId}-${i}`);
        inst.position = nextPos();
        enableCollisionFlash(new PhysicsAggregate(inst, PhysicsShapeType.CONVEX_HULL, BODY, scene), inst as unknown as Mesh);
      }
    }
  });
}
