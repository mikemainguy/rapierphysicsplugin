/**
 * Air and water demo (Rapier only): a glass tank of water with bodies of
 * different materials, a helium balloon on a tether, and a feathers-vs-steel
 * drop test. Bodies get their mass from volume × density, so they are built
 * with PhysicsBody and a shape (PhysicsAggregate always sets a mass).
 */
import {
  Vector3, Quaternion, MeshBuilder, StandardMaterial, Color3, PhysicsBody, PhysicsMotionType,
  PhysicsShapeBox, PhysicsShapeSphere, PhysicsShapeCapsule, PhysicsShapeCylinder, DistanceConstraint,
} from '@babylonjs/core';
import type { Scene, Mesh, PhysicsShape } from '@babylonjs/core';
import { Density, Restitution, Friction } from '@rapierphysicsplugin/client';
import type { RapierPlugin } from '@rapierphysicsplugin/client';
import { RAPIER_MODES } from './types.js';
import type { DemoScene } from './types.js';

/** Tank position: beside the main ground (which spans -10..10). */
const TANK = new Vector3(16, 0, 0);
const TANK_SIZE = 8; // inside width and depth
const WATER_DEPTH = 2; // the surface is at y = 2
const WALL = 0.2;
const WIND = new Vector3(4, 0, 0);
const CURRENT = new Vector3(0, 0, 0.6);

export interface FluidScene {
  /** Turns the wind (air) and a current (water) on or off. */
  setFlow(on: boolean): void;
  dispose(): void;
}

function color(scene: Scene, name: string, rgb: [number, number, number], alpha = 1): StandardMaterial {
  const m = new StandardMaterial(name, scene);
  m.diffuseColor = new Color3(...rgb);
  m.specularColor = new Color3(0.2, 0.2, 0.2);
  m.alpha = alpha;
  return m;
}

export function createFluidScene(scene: Scene, plugin: RapierPlugin): FluidScene {
  const meshes: Mesh[] = [];
  const bodies: PhysicsBody[] = [];
  const disposers: Array<() => void> = [];

  function body(mesh: Mesh, shape: PhysicsShape, motion: PhysicsMotionType, rotation?: Quaternion): PhysicsBody {
    if (rotation) mesh.rotationQuaternion = rotation;
    const b = new PhysicsBody(mesh, motion, false, scene);
    b.shape = shape;
    meshes.push(mesh);
    bodies.push(b);
    return b;
  }

  /** A dynamic body whose mass comes from its volume × density. */
  function solid(mesh: Mesh, shape: PhysicsShape, density: number, restitution: number, friction: number, rotation?: Quaternion): PhysicsBody {
    shape.density = density;
    shape.material = { restitution, friction };
    return body(mesh, shape, PhysicsMotionType.DYNAMIC, rotation);
  }

  // --- The tank: a floor and four glass walls, and the water inside them ---
  const glass = color(scene, 'glass', [0.7, 0.85, 0.95], 0.18);
  const half = TANK_SIZE / 2 + WALL / 2;
  const wallHeight = WATER_DEPTH + 1;
  const walls: Array<[string, Vector3, Vector3]> = [
    ['tankFloor', new Vector3(TANK_SIZE + 2 * WALL, WALL, TANK_SIZE + 2 * WALL), new Vector3(0, -WALL / 2, 0)],
    ['tankWallN', new Vector3(TANK_SIZE + 2 * WALL, wallHeight, WALL), new Vector3(0, wallHeight / 2, half)],
    ['tankWallS', new Vector3(TANK_SIZE + 2 * WALL, wallHeight, WALL), new Vector3(0, wallHeight / 2, -half)],
    ['tankWallE', new Vector3(WALL, wallHeight, TANK_SIZE), new Vector3(half, wallHeight / 2, 0)],
    ['tankWallW', new Vector3(WALL, wallHeight, TANK_SIZE), new Vector3(-half, wallHeight / 2, 0)],
  ];
  for (const [name, size, offset] of walls) {
    const mesh = MeshBuilder.CreateBox(name, { width: size.x, height: size.y, depth: size.z }, scene);
    mesh.position = TANK.add(offset);
    mesh.material = name === 'tankFloor' ? color(scene, 'tankFloorMat', [0.45, 0.45, 0.5]) : glass;
    const shape = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), size, scene);
    shape.material = { friction: Friction.GLASS, restitution: Restitution.GLASS };
    body(mesh, shape, PhysicsMotionType.STATIC);
  }

  // The water: a trigger body; its top is the surface.
  const water = MeshBuilder.CreateBox('water', { width: TANK_SIZE, height: WATER_DEPTH, depth: TANK_SIZE }, scene);
  water.position = TANK.add(new Vector3(0, WATER_DEPTH / 2, 0));
  water.material = color(scene, 'waterMat', [0.15, 0.4, 0.75], 0.35);
  water.isPickable = false;
  const waterShape = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(TANK_SIZE, WATER_DEPTH, TANK_SIZE), scene);
  waterShape.isTrigger = true;
  const waterBody = body(water, waterShape, PhysicsMotionType.STATIC);
  plugin.setFluidRegion(waterBody, { density: Density.WATER });

  // --- Things dropped into the tank ---
  const drop = (x: number, z: number, y = 4) => TANK.add(new Vector3(x, y, z));
  const cube = (name: string, size: number, at: Vector3, mat: StandardMaterial) => {
    const m = MeshBuilder.CreateBox(name, { size }, scene);
    m.position = at;
    m.material = mat;
    return { mesh: m, shape: new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(size, size, size), scene) };
  };
  const ball = (name: string, radius: number, at: Vector3, mat: StandardMaterial) => {
    const m = MeshBuilder.CreateSphere(name, { diameter: radius * 2, segments: 24 }, scene);
    m.position = at;
    m.material = mat;
    return { mesh: m, shape: new PhysicsShapeSphere(Vector3.Zero(), radius, scene) };
  };

  const oak = cube('oakCube', 0.8, drop(-2, -2), color(scene, 'oakMat', [0.55, 0.38, 0.2]));
  solid(oak.mesh, oak.shape, Density.OAK, Restitution.WOOD, Friction.WOOD); // floats 75% under

  const ice = cube('iceCube', 0.8, drop(2, -2), color(scene, 'iceMat', [0.8, 0.93, 1], 0.8));
  solid(ice.mesh, ice.shape, Density.ICE, Restitution.GLASS, Friction.ICE); // floats 92% under

  const foam = ball('foamBall', 0.4, drop(0, 0), color(scene, 'foamMat', [0.95, 0.95, 0.9]));
  solid(foam.mesh, foam.shape, Density.FOAM, Restitution.FOAM, Friction.PLASTIC); // floats high

  const steel = ball('steelBall', 0.25, drop(-2, 2, 5), color(scene, 'steelMat', [0.6, 0.62, 0.65]));
  solid(steel.mesh, steel.shape, Density.STEEL, Restitution.STEEL, Friction.STEEL); // sinks

  // A plank dropped in on its edge turns itself flat.
  const plankMesh = MeshBuilder.CreateBox('pinePlank', { width: 2, height: 0.3, depth: 0.8 }, scene);
  plankMesh.position = drop(2, 2, 4.5);
  plankMesh.material = color(scene, 'pineMat', [0.85, 0.7, 0.45]);
  solid(plankMesh, new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(2, 0.3, 0.8), scene),
    Density.PINE, Restitution.WOOD, Friction.WOOD, Quaternion.FromEulerAngles(0, 0, (80 * Math.PI) / 180));

  // A rubber-coated capsule at half the density of water floats on its axis.
  const capsuleMesh = MeshBuilder.CreateCapsule('capsule', { height: 2, radius: 0.35, orientation: Vector3.Right() }, scene);
  capsuleMesh.position = drop(0, 3, 4.5);
  capsuleMesh.material = color(scene, 'capsuleMat', [0.8, 0.2, 0.2]);
  solid(capsuleMesh, new PhysicsShapeCapsule(new Vector3(-0.65, 0, 0), new Vector3(0.65, 0, 0), 0.35, scene),
    500, Restitution.RUBBER, Friction.RUBBER);

  // An oak log, standing on end, settles upright 75% under.
  const logMesh = MeshBuilder.CreateCylinder('oakLog', { height: 1.2, diameter: 0.6 }, scene);
  logMesh.position = drop(0, -3, 4.5);
  logMesh.material = color(scene, 'logMat', [0.5, 0.33, 0.18]);
  solid(logMesh, new PhysicsShapeCylinder(new Vector3(0, -0.6, 0), new Vector3(0, 0.6, 0), 0.3, scene),
    Density.OAK, Restitution.WOOD, Friction.WOOD);

  // --- A helium balloon on a tether ---
  const postMesh = MeshBuilder.CreateBox('balloonPost', { width: 0.3, height: 1, depth: 0.3 }, scene);
  postMesh.position = new Vector3(-6, 1.5, 6);
  postMesh.material = color(scene, 'postMat', [0.3, 0.3, 0.3]);
  const post = body(postMesh, new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(0.3, 1, 0.3), scene), PhysicsMotionType.STATIC);
  // Average density of rubber skin plus helium: well under air's 1.225 kg/m³, so it rises.
  const balloon = ball('balloon', 0.5, new Vector3(-6, 3, 6), color(scene, 'balloonMat', [0.95, 0.3, 0.5]));
  const balloonBody = solid(balloon.mesh, balloon.shape, 0.5, Restitution.RUBBER, Friction.RUBBER);
  const tether = new DistanceConstraint(4, scene);
  post.addConstraint(balloonBody, tether);
  disposers.push(() => tether.dispose());

  // --- Drop test: a cube of feathers and a steel ball, released together ---
  const feathers = cube('featherCube', 0.6, new Vector3(-3, 12, -6), color(scene, 'featherMat', [1, 1, 0.95]));
  solid(feathers.mesh, feathers.shape, Density.FEATHERS, Restitution.FOAM, Friction.PLASTIC); // drifts down at ~3 m/s
  const pellet = ball('steelPellet', 0.15, new Vector3(-1, 12, -6), color(scene, 'pelletMat', [0.6, 0.62, 0.65]));
  solid(pellet.mesh, pellet.shape, Density.STEEL, Restitution.STEEL, Friction.STEEL); // lands in ~1.5 s

  // --- Air ---
  plugin.setFluidMedium({ density: Density.AIR });

  return {
    setFlow(on: boolean) {
      plugin.setFluidMedium({ density: Density.AIR, velocity: on ? WIND : undefined });
      plugin.setFluidRegion(waterBody, { density: Density.WATER, velocity: on ? CURRENT : undefined });
    },
    dispose() {
      for (const d of disposers) d();
      plugin.setFluidMedium(null);
      for (const b of bodies) b.dispose();
      for (const m of meshes) m.dispose();
    },
  };
}

/** Wind (air) and current (water) stay on or off across rebuilds. */
let flowOn = false;

export const fluidsScene: DemoScene = {
  id: 'air-and-water',
  modes: RAPIER_MODES,
  toggle: { label: 'Air & water', color: '#1976d2', title: 'A tank of water, a helium balloon and a feathers-vs-steel drop, in air' },
  // Local Reset builds it again so the drop test reruns; a server reset already removed its bodies.
  onLocalReset: 'rebuild',
  onServerReset: 'off',
  create({ scene, rapier }) {
    const fluids = createFluidScene(scene, rapier!);
    fluids.setFlow(flowOn);
    return {
      controls: [{
        label: () => `Wind: ${flowOn ? 'ON' : 'OFF'}`,
        color: '#1976d2',
        title: 'Wind in the air and a current in the tank',
        onClick: () => { flowOn = !flowOn; fluids.setFlow(flowOn); },
      }],
      dispose: () => fluids.dispose(),
    };
  },
};
