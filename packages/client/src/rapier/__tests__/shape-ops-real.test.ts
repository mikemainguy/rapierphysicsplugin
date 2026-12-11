/**
 * Shape creation, bounds and debug geometry against real Babylon (NullEngine)
 * and real Rapier. Expected values follow Babylon's Havok plugin, which this
 * plugin is a drop-in replacement for. Each case is checked by where the shape
 * actually collides (a raycast), not by inspecting internal maps.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  NullEngine, Scene, Vector3, Quaternion, MeshBuilder, TransformNode, PhysicsBody, PhysicsMotionType,
  PhysicsShape, PhysicsShapeType, PhysicsShapeBox, PhysicsShapeSphere, PhysicsShapeCapsule, PhysicsShapeCylinder,
  PhysicsShapeMesh, PhysicsShapeConvexHull, PhysicsShapeContainer, PhysicsShapeGroundMesh, PhysicsShapeHeightField,
  PhysicsRaycastResult, Matrix,
} from '@babylonjs/core';
import type { Mesh } from '@babylonjs/core';
import type { ShapeDescriptor, ContainerShapeParams, ContainerChildShape } from '@rapierphysicsplugin/shared';
import { RapierPlugin } from '../plugin.js';
import { colliderDescFromDescriptor } from '@rapierphysicsplugin/shared';
import { shapeInfoToDescriptor } from '../../networked/body-ops.js';

let engine: NullEngine;
let scene: Scene;
let plugin: RapierPlugin;

beforeAll(async () => {
  await RAPIER.init();
  engine = new NullEngine();
  scene = new Scene(engine);
  plugin = new RapierPlugin(RAPIER, new Vector3(0, -9.81, 0));
  scene.enablePhysics(new Vector3(0, -9.81, 0), plugin as never);
});

afterAll(() => {
  scene.dispose();
  engine.dispose();
});

const bodies: PhysicsBody[] = [];
afterEach(() => {
  for (const b of bodies.splice(0)) b.dispose();
});

function staticBody(shape: PhysicsShape, opts: { position?: Vector3; node?: TransformNode } = {}): PhysicsBody {
  const node = opts.node ?? new TransformNode('n', scene);
  if (opts.position) node.position.copyFrom(opts.position);
  const body = new PhysicsBody(node, PhysicsMotionType.STATIC, false, scene);
  body.shape = shape;
  bodies.push(body);
  return body;
}

/** Height of the top surface at (x, z), by casting a ray straight down; null on a miss. */
function topAt(x: number, z = 0): number | null {
  plugin.world.step();
  const r = new PhysicsRaycastResult();
  plugin.raycast(new Vector3(x, 10, z), new Vector3(x, -10, z), r);
  return r.hasHit ? r.hitPointWorld.y : null;
}

const box = (extents = new Vector3(1, 1, 1), center = Vector3.Zero(), rotation = Quaternion.Identity()) =>
  new PhysicsShapeBox(center, rotation, extents, scene);

describe('primitive shapes honour their own offset (as in Havok)', () => {
  it('box: plain unit box at the origin', () => {
    staticBody(box());
    expect(topAt(0)).toBeCloseTo(0.5, 4);
    expect(topAt(0.6)).toBeNull();
  });

  it('box: center moves the collider within the body', () => {
    staticBody(box(new Vector3(1, 1, 1), new Vector3(2, 0, 0)));
    expect(topAt(2)).toBeCloseTo(0.5, 4);
    expect(topAt(0)).toBeNull();
  });

  it('box: rotation turns the collider', () => {
    staticBody(box(new Vector3(1, 1, 1), Vector3.Zero(), Quaternion.FromEulerAngles(0, 0, Math.PI / 4)));
    expect(topAt(0)).toBeCloseTo(Math.SQRT1_2, 3); // corner up
  });

  it('box: center is relative to the body position', () => {
    staticBody(box(new Vector3(1, 1, 1), new Vector3(2, 0, 0)), { position: new Vector3(0, 3, 0) });
    expect(topAt(2)).toBeCloseTo(3.5, 4);
  });

  it('sphere: center moves the collider', () => {
    staticBody(new PhysicsShapeSphere(new Vector3(0, 1, 0), 0.5, scene));
    expect(topAt(0)).toBeCloseTo(1.5, 4);
  });

  it('capsule: runs from pointA to pointB (vertical, off-centre)', () => {
    staticBody(new PhysicsShapeCapsule(new Vector3(0, 0, 0), new Vector3(0, 2, 0), 0.25, scene));
    expect(topAt(0)).toBeCloseTo(2.25, 4);
  });

  it('capsule: horizontal along X', () => {
    staticBody(new PhysicsShapeCapsule(new Vector3(-1, 0, 0), new Vector3(1, 0, 0), 0.25, scene));
    expect(topAt(0)).toBeCloseTo(0.25, 4);
    expect(topAt(0.9)).toBeCloseTo(0.25, 4);
    expect(topAt(1.3)).toBeNull();
  });

  it('capsule: pointing straight down', () => {
    staticBody(new PhysicsShapeCapsule(new Vector3(0, 1, 0), new Vector3(0, -1, 0), 0.25, scene));
    expect(topAt(0)).toBeCloseTo(1.25, 4);
  });

  it('cylinder: horizontal along Z', () => {
    staticBody(new PhysicsShapeCylinder(new Vector3(0, 0, -1), new Vector3(0, 0, 1), 0.25, scene));
    expect(topAt(0, 0.9)).toBeCloseTo(0.25, 4);
    expect(topAt(0, 1.1)).toBeNull();
  });
});

describe('mesh and convex hull shapes', () => {
  const scaledBox = (scale: number): Mesh => {
    const m = MeshBuilder.CreateBox('b', { size: 1 }, scene);
    m.scaling.setAll(scale);
    return m;
  };

  it('mesh: the mesh scaling is baked in', () => {
    const m = scaledBox(2);
    staticBody(new PhysicsShapeMesh(m, scene), { node: m });
    expect(topAt(0)).toBeCloseTo(1, 4);
    expect(topAt(0.8)).toBeCloseTo(1, 4);
    m.dispose();
  });

  it('convex hull: the mesh scaling is baked in', () => {
    const m = scaledBox(2);
    staticBody(new PhysicsShapeConvexHull(m, scene), { node: m });
    expect(topAt(0.8)).toBeCloseTo(1, 4);
    m.dispose();
  });

  it('mesh: includeChildMeshes adds child meshes in place', () => {
    const root = MeshBuilder.CreateBox('root', { size: 1 }, scene);
    const child = MeshBuilder.CreateBox('child', { size: 1 }, scene);
    child.parent = root;
    child.position.set(3, 0, 0);
    const shape = new PhysicsShape({ type: PhysicsShapeType.MESH, parameters: { mesh: root, includeChildMeshes: true } }, scene);
    staticBody(shape, { node: root });
    expect(topAt(0)).toBeCloseTo(0.5, 4);
    expect(topAt(3)).toBeCloseTo(0.5, 4);
    root.dispose();
  });

  it('mesh: without includeChildMeshes, children are ignored', () => {
    const root = MeshBuilder.CreateBox('root', { size: 1 }, scene);
    const child = MeshBuilder.CreateBox('child', { size: 1 }, scene);
    child.parent = root;
    child.position.set(3, 0, 0);
    staticBody(new PhysicsShapeMesh(root, scene), { node: root });
    expect(topAt(3)).toBeNull();
    root.dispose();
  });

  it('mesh without a mesh falls back to a small ball instead of throwing', () => {
    const shape = new PhysicsShape({ type: PhysicsShapeType.MESH, parameters: {} }, scene);
    staticBody(shape);
    expect(topAt(0)).toBeCloseTo(0.5, 4);
  });
});

describe('heightfields', () => {
  const slope = (x: number, z: number) => x / 2 + z / 4;

  it('from a ground mesh matches the mesh surface', () => {
    const g = MeshBuilder.CreateGround('g', { width: 8, height: 8, subdivisionsX: 4, subdivisionsY: 8, updatable: true }, scene);
    const p = g.getVerticesData('position')!;
    for (let i = 0; i < p.length; i += 3) p[i + 1] = slope(p[i], p[i + 2]);
    g.updateVerticesData('position', p);
    g.refreshBoundingInfo();
    staticBody(new PhysicsShapeGroundMesh(g, scene), { node: g });
    for (const [x, z] of [[2, 0], [0, 2], [-2, -3], [2, 3]]) {
      expect(topAt(x, z)).toBeCloseTo(slope(x, z), 3);
    }
    g.dispose();
  });

  it('from explicit heightFieldData uses Babylon\'s layout (row per z from max Z, x along the row)', () => {
    const nx = 11, nz = 6; // 10 m by 10 m, non-square sample grid
    const data = new Float32Array(nx * nz);
    for (let zi = 0; zi < nz; zi++) {
      for (let xi = 0; xi < nx; xi++) {
        data[(nz - 1 - zi) * nx + xi] = slope(-5 + xi, -5 + zi * 2);
      }
    }
    staticBody(new PhysicsShapeHeightField(10, 10, nx, nz, data, scene));
    for (const [x, z] of [[3, 0], [0, 3], [2, 2], [-4, -1]]) {
      expect(topAt(x, z)).toBeCloseTo(slope(x, z), 3);
    }
  });
});

describe('containers', () => {
  it('one child shape reused in several slots, with and without a translation', () => {
    const c = new PhysicsShapeContainer(scene);
    const child = box();
    c.addChild(child, new Vector3(-2, 0, 0));
    c.addChild(child, new Vector3(2, 0, 0));
    c.addChild(child); // no translation: at the origin, not wherever the last slot was
    staticBody(c);
    expect(topAt(-2)).toBeCloseTo(0.5, 4);
    expect(topAt(2)).toBeCloseTo(0.5, 4);
    expect(topAt(0)).toBeCloseTo(0.5, 4);
  });

  it('children added with addChildFromParent each keep their own place', () => {
    // Babylon passes its shared temporary vectors to the plugin here.
    const c = new PhysicsShapeContainer(scene);
    const parent = new TransformNode('parent', scene);
    for (const x of [-2, 2]) {
      const childNode = new TransformNode('child', scene);
      childNode.position.x = x;
      c.addChildFromParent(parent, box(), childNode);
    }
    staticBody(c);
    expect(topAt(-2)).toBeCloseTo(0.5, 4);
    expect(topAt(2)).toBeCloseTo(0.5, 4);
  });

  it('adding a shape to a container does not move it when used on its own', () => {
    const child = box();
    const c = new PhysicsShapeContainer(scene);
    c.addChild(child, new Vector3(5, 0, 0));
    staticBody(c);
    staticBody(child, { position: new Vector3(-5, 0, 0) });
    expect(topAt(5)).toBeCloseTo(0.5, 4);
    expect(topAt(-5)).toBeCloseTo(0.5, 4);
  });

  it('a child keeps its own offset inside its slot (slot pose composed with shape pose)', () => {
    const c = new PhysicsShapeContainer(scene);
    // Child box centred at (1,0,0) in its own space; slot rotated 90° about Y and moved up 2.
    c.addChild(box(new Vector3(1, 1, 1), new Vector3(1, 0, 0)), new Vector3(0, 2, 0), Quaternion.FromEulerAngles(0, Math.PI / 2, 0));
    staticBody(c);
    // +90° about Y maps +X to -Z.
    expect(topAt(0, -1)).toBeCloseTo(2.5, 4);
    expect(topAt(1, 0)).toBeNull();
  });

  it('removeChild rebuilds the colliders', () => {
    const c = new PhysicsShapeContainer(scene);
    c.addChild(box(), new Vector3(-2, 0, 0));
    c.addChild(box(), new Vector3(2, 0, 0));
    staticBody(c);
    c.removeChild(0);
    expect(topAt(-2)).toBeNull();
    expect(topAt(2)).toBeCloseTo(0.5, 4);
    expect(c.getNumChildren()).toBe(1);
  });
});

describe('bounding boxes (Havok semantics)', () => {
  it('shape bounds are in the shape\'s own space, wherever the body is', () => {
    const s = box(new Vector3(1, 2, 3));
    staticBody(s, { position: new Vector3(5, 0, 0) });
    const bb = plugin.getBoundingBox(s);
    expect(bb.minimum.asArray()).toEqual([-0.5, -1, -1.5]);
    expect(bb.maximum.asArray()).toEqual([0.5, 1, 1.5]);
  });

  it('shape bounds include the shape offset and rotation', () => {
    const s = box(new Vector3(1, 1, 1), new Vector3(2, 0, 0), Quaternion.FromEulerAngles(0, 0, Math.PI / 4));
    const bb = plugin.getBoundingBox(s); // no body needed
    expect(bb.minimum.x).toBeCloseTo(2 - Math.SQRT1_2, 4);
    expect(bb.maximum.y).toBeCloseTo(Math.SQRT1_2, 4);
  });

  it('horizontal capsule bounds are exact', () => {
    const bb = plugin.getBoundingBox(new PhysicsShapeCapsule(new Vector3(-1, 0, 0), new Vector3(1, 0, 0), 0.25, scene));
    expect(bb.minimum.x).toBeCloseTo(-1.25, 4);
    expect(bb.maximum.x).toBeCloseTo(1.25, 4);
    expect(bb.maximum.y).toBeCloseTo(0.25, 4);
  });

  it('container bounds cover all children', () => {
    const c = new PhysicsShapeContainer(scene);
    c.addChild(box(), new Vector3(-2, 0, 0));
    c.addChild(new PhysicsShapeSphere(Vector3.Zero(), 1, scene), new Vector3(3, 0, 0));
    staticBody(c);
    const bb = plugin.getBoundingBox(c);
    expect(bb.minimum.x).toBeCloseTo(-2.5, 4);
    expect(bb.maximum.x).toBeCloseTo(4, 4);
  });

  it('body bounds carry the body\'s world transform', () => {
    const body = staticBody(box(), { position: new Vector3(5, 0, 0) });
    body.transformNode.computeWorldMatrix(true);
    const bb = plugin.getBodyBoundingBox(body);
    expect(bb.minimum.x).toBeCloseTo(-0.5, 4);
    expect(bb.minimumWorld.x).toBeCloseTo(4.5, 4);
    expect(bb.maximumWorld.x).toBeCloseTo(5.5, 4);
  });
});

describe('debug geometry (getBodyGeometry)', () => {
  const geo = (b: PhysicsBody) => plugin.getBodyGeometry(b) as { positions: Float32Array; indices: Uint32Array };
  const xRange = (p: Float32Array) => {
    let min = Infinity, max = -Infinity;
    for (let i = 0; i < p.length; i += 3) { min = Math.min(min, p[i]); max = Math.max(max, p[i]); }
    return [min, max];
  };

  it('is drawn where the shape collides (box centre)', () => {
    const b = staticBody(box(new Vector3(1, 1, 1), new Vector3(2, 0, 0)));
    const [min, max] = xRange(geo(b).positions);
    expect(min).toBeCloseTo(1.5, 4);
    expect(max).toBeCloseTo(2.5, 4);
  });

  it('draws a horizontal capsule horizontally', () => {
    const b = staticBody(new PhysicsShapeCapsule(new Vector3(-1, 0, 0), new Vector3(1, 0, 0), 0.25, scene));
    const [min, max] = xRange(geo(b).positions);
    expect(min).toBeCloseTo(-1.25, 3);
    expect(max).toBeCloseTo(1.25, 3);
  });

  it('is stable across calls and does not change the stored mesh (container with a mesh child)', () => {
    const m = MeshBuilder.CreateBox('b', { size: 1 }, scene);
    const c = new PhysicsShapeContainer(scene);
    c.addChild(new PhysicsShapeMesh(m, scene), new Vector3(3, 0, 0));
    const b = staticBody(c);
    const first = xRange(geo(b).positions);
    const second = xRange(geo(b).positions);
    expect(first).toEqual([2.5, 3.5]);
    expect(second).toEqual(first);
    expect(topAt(3)).toBeCloseTo(0.5, 4);
    m.dispose();
  });

  it('merges container children with valid indices', () => {
    const c = new PhysicsShapeContainer(scene);
    c.addChild(box(), new Vector3(-2, 0, 0));
    c.addChild(box(), new Vector3(2, 0, 0));
    const g = geo(staticBody(c));
    expect(g.positions.length).toBe(2 * 8 * 3);
    expect(Math.max(...g.indices)).toBe(15);
  });

  it('covers heightfields and convex hulls', () => {
    const g = MeshBuilder.CreateGround('g', { width: 4, height: 4, subdivisions: 4 }, scene);
    expect(geo(staticBody(new PhysicsShapeGroundMesh(g, scene), { node: g })).positions.length).toBe(25 * 3);
    const m = MeshBuilder.CreateBox('b', { size: 1 }, scene);
    const hull = geo(staticBody(new PhysicsShapeConvexHull(m, scene), { node: m }));
    expect(hull.indices.length).toBeGreaterThan(0);
    g.dispose();
    m.dispose();
  });
});

describe('shape properties', () => {
  it('material, density, trigger and filters apply to existing and later colliders', () => {
    const s = box();
    s.material = { friction: 0.9, restitution: 0.3 };
    s.density = 4;
    s.filterMembershipMask = 0b10;
    s.filterCollideMask = 0b01;
    const b = staticBody(s);
    const [col] = plugin.bodyToColliders.get(b)!;
    expect(col.friction()).toBeCloseTo(0.9);
    expect(col.restitution()).toBeCloseTo(0.3);
    expect(col.density()).toBe(4);
    expect(col.collisionGroups()).toBe((0b10 << 16) | 0b01);

    s.isTrigger = true;
    expect(col.isSensor()).toBe(true);
    expect(plugin.getMaterial(s)).toEqual({ friction: 0.9, restitution: 0.3 });
    expect(plugin.getDensity(s)).toBe(4);
  });

  it('disposing a shape forgets it', () => {
    const s = box();
    s.dispose();
    expect(plugin.shapeTypeMap.has(s)).toBe(false);
    expect(plugin.shapeToColliderDesc.has(s)).toBe(false);
  });
});

describe('thin instances', () => {
  const instanced = () => {
    engine.getCaps().instancedArrays = true; // NullEngine reports no instancing support by default
    const m = MeshBuilder.CreateBox('inst', { size: 1 }, scene);
    m.thinInstanceAdd([Matrix.Translation(-3, 0, 0), Matrix.Translation(3, 0, 0)]);
    return m;
  };

  it('every instance gets the shape\'s offset and properties', () => {
    const m = instanced();
    const s = box(new Vector3(1, 1, 1), new Vector3(0, 1, 0));
    s.material = { friction: 0.8, restitution: 0.1 };
    s.filterMembershipMask = 0b100;
    const body = new PhysicsBody(m, PhysicsMotionType.STATIC, false, scene);
    bodies.push(body);
    body.shape = s;
    expect(topAt(-3)).toBeCloseTo(1.5, 4);
    expect(topAt(3)).toBeCloseTo(1.5, 4);
    for (const cols of plugin.bodyToInstanceColliders.get(body)!) {
      expect(cols[0].friction()).toBeCloseTo(0.8);
      expect(cols[0].collisionGroups() >>> 16).toBe(0b100);
    }
    m.dispose();
  });

  it('numInstances, motion type of added instances, and dispose behave as in Babylon', () => {
    const m = instanced();
    const body = new PhysicsBody(m, PhysicsMotionType.STATIC, false, scene);
    body.shape = box();
    expect(body.numInstances).toBe(2);
    m.thinInstanceAdd(Matrix.Translation(0, 0, 6));
    body.updateBodyInstances();
    expect(body.numInstances).toBe(3);
    expect(plugin.getMotionType(body, 2)).toBe(PhysicsMotionType.STATIC);
    expect(topAt(0, 6)).toBeCloseTo(0.5, 4);
    expect(() => body.dispose()).not.toThrow();
    m.dispose();
  });

  it('instances of a mesh shape get colliders', () => {
    const m = instanced();
    const body = new PhysicsBody(m, PhysicsMotionType.STATIC, false, scene);
    bodies.push(body);
    body.shape = new PhysicsShapeMesh(MeshBuilder.CreateBox('src', { size: 1 }, scene), scene);
    expect(topAt(-3)).toBeCloseTo(0.5, 4);
    expect(topAt(3)).toBeCloseTo(0.5, 4);
    m.dispose();
  });
});

describe('networked wire descriptors collide where local colliders do', () => {
  /** Build a wire descriptor the way the server does (container children carry their pose). */
  function buildLikeServer(world: RAPIER.World, desc: ShapeDescriptor): void {
    const rb = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    const children = desc.type === 'container'
      ? (desc.params as ContainerShapeParams).children
      : [{ shape: desc }];
    for (const child of children as ContainerChildShape[]) {
      const cd = colliderDescFromDescriptor(RAPIER, child.shape)!;
      if (child.translation) cd.setTranslation(child.translation.x, child.translation.y, child.translation.z);
      if (child.rotation) cd.setRotation(child.rotation);
      world.createCollider(cd, rb);
    }
  }
  function serverTopAt(world: RAPIER.World, x: number, z = 0): number | null {
    world.step();
    const hit = world.castRay(new RAPIER.Ray({ x, y: 10, z }, { x: 0, y: -1, z: 0 }), 20, true);
    return hit ? 10 - hit.timeOfImpact : null;
  }

  const cases: Array<[string, PhysicsShapeType, Record<string, unknown>, Array<[number, number]>]> = [
    ['box with centre and rotation', PhysicsShapeType.BOX, { extents: new Vector3(1, 1, 1), center: new Vector3(2, 0, 0), rotation: Quaternion.FromEulerAngles(0, 0, Math.PI / 4) }, [[2, 0], [2.6, 0], [0, 0]]],
    ['sphere with centre', PhysicsShapeType.SPHERE, { radius: 0.5, center: new Vector3(0, 1, 0) }, [[0, 0], [0.3, 0]]],
    ['horizontal capsule', PhysicsShapeType.CAPSULE, { pointA: new Vector3(-1, 0, 0), pointB: new Vector3(1, 0, 0), radius: 0.25 }, [[0, 0], [0.9, 0], [1.3, 0]]],
    ['cylinder along Z', PhysicsShapeType.CYLINDER, { pointA: new Vector3(0, 0, -1), pointB: new Vector3(0, 0, 1), radius: 0.25 }, [[0, 0.9], [0, 1.1]]],
  ];

  it.each(cases)('%s', (_name, type, options, points) => {
    const wire = shapeInfoToDescriptor({ type, options } as never)!;
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    buildLikeServer(world, wire);
    staticBody(new PhysicsShape({ type, parameters: options }, scene));
    for (const [x, z] of points) {
      const local = topAt(x, z);
      const remote = serverTopAt(world, x, z);
      if (local === null) expect(remote).toBeNull();
      else expect(remote).toBeCloseTo(local, 4);
    }
    world.free();
  });

  it('container children compose their slot pose with their own offset', () => {
    const c = new PhysicsShapeContainer(scene);
    const child = box(new Vector3(1, 1, 1), new Vector3(1, 0, 0));
    c.addChild(child, new Vector3(0, 2, 0), Quaternion.FromEulerAngles(0, Math.PI / 2, 0));
    staticBody(c);
    const state = { compoundChildren: plugin.compoundChildren, shapeDensityMap: plugin.shapeDensityMap, shapeParamsCache: new Map([[child, { type: PhysicsShapeType.BOX, options: { extents: new Vector3(1, 1, 1), center: new Vector3(1, 0, 0) } }]]) };
    const wire = shapeInfoToDescriptor({ type: PhysicsShapeType.CONTAINER, options: {} }, state as never, c)!;
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    buildLikeServer(world, wire);
    expect(serverTopAt(world, 0, -1)).toBeCloseTo(topAt(0, -1)!, 4);
    expect(serverTopAt(world, 1, 0)).toBeNull();
    world.free();
  });
});
