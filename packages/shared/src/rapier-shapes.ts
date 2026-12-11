/**
 * Building Rapier shapes and collider descriptions from wire descriptors.
 * Used by the local plugin and the server, so both build the same colliders.
 */
import type RAPIER from '@dimforge/rapier3d-compat';
import type { ShapeDescriptor } from './types.js';

/** A Float32Array of the data, copied only when it isn't one already (e.g. bytes off the wire). */
export function toFloat32Array(data: unknown): Float32Array {
  if (data instanceof Float32Array) return data;
  if (ArrayBuffer.isView(data)) return new Float32Array(alignedCopy(data));
  return new Float32Array(data as ArrayLike<number>);
}

/** A Uint32Array of the data, copied only when it isn't one already. */
export function toUint32Array(data: unknown): Uint32Array {
  if (data instanceof Uint32Array) return data;
  if (ArrayBuffer.isView(data)) return new Uint32Array(alignedCopy(data));
  return new Uint32Array(data as ArrayLike<number>);
}

function alignedCopy(view: ArrayBufferView): ArrayBuffer {
  const aligned = new ArrayBuffer(view.byteLength);
  new Uint8Array(aligned).set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  return aligned;
}

/** An unposed collider description for a descriptor; null for containers and unknown types. */
export function colliderDescFromDescriptor(rapier: typeof RAPIER, desc: ShapeDescriptor): RAPIER.ColliderDesc | null {
  const p = desc.params as Record<string, any>;
  switch (desc.type) {
    case 'box': return rapier.ColliderDesc.cuboid(p.halfExtents.x, p.halfExtents.y, p.halfExtents.z);
    case 'sphere': return rapier.ColliderDesc.ball(p.radius);
    case 'capsule': return rapier.ColliderDesc.capsule(p.halfHeight, p.radius);
    case 'cylinder': return rapier.ColliderDesc.cylinder(p.halfHeight, p.radius);
    case 'mesh': return rapier.ColliderDesc.trimesh(toFloat32Array(p.vertices), toUint32Array(p.indices));
    case 'convex_hull': return rapier.ColliderDesc.convexHull(toFloat32Array(p.vertices)) ?? null;
    case 'heightfield':
      return rapier.ColliderDesc.heightfield(
        p.numSamplesZ - 1, p.numSamplesX - 1, toFloat32Array(p.heights),
        new rapier.Vector3(p.sizeX, 1, p.sizeZ),
        rapier.HeightFieldFlags.FIX_INTERNAL_EDGES,
      );
    default: return null;
  }
}

/** A collider description with a copy of a live shape (to clone a collider onto another body). */
export function colliderDescFromShape(rapier: typeof RAPIER, shape: RAPIER.Shape): RAPIER.ColliderDesc | null {
  const s = shape as any;
  switch (shape.type) {
    case rapier.ShapeType.Ball: return rapier.ColliderDesc.ball(s.radius);
    case rapier.ShapeType.Cuboid: return rapier.ColliderDesc.cuboid(s.halfExtents.x, s.halfExtents.y, s.halfExtents.z);
    case rapier.ShapeType.Capsule: return rapier.ColliderDesc.capsule(s.halfHeight, s.radius);
    case rapier.ShapeType.Cylinder: return rapier.ColliderDesc.cylinder(s.halfHeight, s.radius);
    case rapier.ShapeType.ConvexPolyhedron: return s.vertices ? rapier.ColliderDesc.convexHull(new Float32Array(s.vertices)) : null;
    case rapier.ShapeType.TriMesh: return rapier.ColliderDesc.trimesh(new Float32Array(s.vertices), new Uint32Array(s.indices));
    case rapier.ShapeType.HeightField: return rapier.ColliderDesc.heightfield(s.nrows, s.ncols, new Float32Array(s.heights), s.scale, s.flags);
    default: return null;
  }
}

/** Whether Rapier can cast or measure this shape in a query (it can't for meshes and heightfields). */
export function isQueryShape(rapier: typeof RAPIER, shape: RAPIER.Shape): boolean {
  return shape.type !== rapier.ShapeType.TriMesh && shape.type !== rapier.ShapeType.HeightField;
}

/** The shape to cast or measure for a descriptor; null when Rapier can't use that type in a query. */
export function queryShapeFromDescriptor(rapier: typeof RAPIER, desc: ShapeDescriptor): RAPIER.Shape | null {
  const p = desc.params as Record<string, any>;
  switch (desc.type) {
    case 'box': return new rapier.Cuboid(p.halfExtents.x, p.halfExtents.y, p.halfExtents.z);
    case 'sphere': return new rapier.Ball(p.radius);
    case 'capsule': return new rapier.Capsule(p.halfHeight, p.radius);
    case 'cylinder': return new rapier.Cylinder(p.halfHeight, p.radius);
    case 'convex_hull': return new rapier.ConvexPolyhedron(toFloat32Array(p.vertices), null);
    default: return null;
  }
}

/** Radius of a sphere around the shape's origin that contains it in any rotation. */
export function shapeBoundingRadius(shape: RAPIER.Shape): number {
  const s = shape as unknown as { halfExtents?: RAPIER.Vector; radius?: number; halfHeight?: number; vertices?: Float32Array };
  if (s.halfExtents) return Math.hypot(s.halfExtents.x, s.halfExtents.y, s.halfExtents.z);
  if (s.vertices) {
    let max2 = 0;
    for (let i = 0; i + 2 < s.vertices.length; i += 3) {
      max2 = Math.max(max2, s.vertices[i] ** 2 + s.vertices[i + 1] ** 2 + s.vertices[i + 2] ** 2);
    }
    return Math.sqrt(max2);
  }
  if (s.halfHeight !== undefined && s.radius !== undefined) return s.halfHeight + s.radius;
  return s.radius ?? 0;
}
