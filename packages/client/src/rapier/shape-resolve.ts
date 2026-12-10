import type RAPIER from '@dimforge/rapier3d-compat';
import { Vector3, Matrix, Mesh, InstancedMesh, PhysicsShapeType } from '@babylonjs/core';
import type { AbstractMesh, PhysicsShapeParameters } from '@babylonjs/core';
import type { ShapeDescriptor, Vec3, Quat } from '@rapierphysicsplugin/shared';

/**
 * A Babylon shape turned into Rapier terms: the shape itself, centred on its
 * own origin and aligned with Rapier's axes, plus where it sits inside the body.
 *
 * Babylon (and the Havok plugin this mirrors) lets a shape carry its own offset:
 * a box or sphere `center`, a box `rotation`, a capsule or cylinder running
 * from `pointA` to `pointB`. Rapier shapes are always centred and Y-aligned, so
 * the offset becomes the collider's position relative to its body.
 *
 * This is shared by local mode (ColliderDesc) and networked mode (wire
 * ShapeDescriptor) so the two cannot disagree about what a shape is.
 */
export interface ResolvedShape {
  descriptor: ShapeDescriptor;
  translation?: Vec3;
  rotation?: Quat;
}

const EPS = 1e-9;

function isIdentityTranslation(t: Vec3): boolean {
  return Math.abs(t.x) < EPS && Math.abs(t.y) < EPS && Math.abs(t.z) < EPS;
}

function isIdentityRotation(q: Quat): boolean {
  return Math.abs(q.x) < EPS && Math.abs(q.y) < EPS && Math.abs(q.z) < EPS;
}

function withPose(descriptor: ShapeDescriptor, translation?: Vec3, rotation?: Quat): ResolvedShape {
  const r: ResolvedShape = { descriptor };
  if (translation && !isIdentityTranslation(translation)) r.translation = { x: translation.x, y: translation.y, z: translation.z };
  if (rotation && !isIdentityRotation(rotation)) r.rotation = { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w };
  return r;
}

/** Rotation taking +Y onto the direction from a to b (Rapier capsules and cylinders run along Y). */
export function rotationFromYTo(a: Vec3, b: Vec3): Quat {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const len = Math.hypot(dx, dy, dz);
  if (len < EPS) return { x: 0, y: 0, z: 0, w: 1 };
  const nx = dx / len, ny = dy / len, nz = dz / len;
  if (ny < -1 + 1e-9) return { x: 1, y: 0, z: 0, w: 0 }; // pointing straight down: half turn about X
  // q = (Y × n, 1 + Y·n), normalised
  const qx = nz, qy = 0, qz = -nx, qw = 1 + ny;
  const ql = Math.hypot(qx, qy, qz, qw);
  return { x: qx / ql, y: qy / ql, z: qz / ql, w: qw / ql };
}

/** Rotate v by unit quaternion q. */
export function rotateVec(q: Quat, v: Vec3): Vec3 {
  const { x: qx, y: qy, z: qz, w: qw } = q;
  const ix = qw * v.x + qy * v.z - qz * v.y;
  const iy = qw * v.y + qz * v.x - qx * v.z;
  const iz = qw * v.z + qx * v.y - qy * v.x;
  const iw = -qx * v.x - qy * v.y - qz * v.z;
  return {
    x: ix * qw + iw * -qx + iy * -qz - iz * -qy,
    y: iy * qw + iw * -qy + iz * -qx - ix * -qz,
    z: iz * qw + iw * -qz + ix * -qy - iy * -qx,
  };
}

export function multiplyQuat(a: Quat, b: Quat): Quat {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

/** Pose of a shape placed at `outer` (e.g. a container child slot), when the shape has its own `inner` pose. */
export function composePose(
  outerT: Vec3 | undefined, outerR: Quat | undefined,
  innerT: Vec3 | undefined, innerR: Quat | undefined,
): { translation: Vec3; rotation: Quat } {
  const oT = outerT ?? { x: 0, y: 0, z: 0 };
  const oR = outerR ?? { x: 0, y: 0, z: 0, w: 1 };
  const iT = innerT ?? { x: 0, y: 0, z: 0 };
  const iR = innerR ?? { x: 0, y: 0, z: 0, w: 1 };
  const r = rotateVec(oR, iT);
  return { translation: { x: oT.x + r.x, y: oT.y + r.y, z: oT.z + r.z }, rotation: multiplyQuat(oR, iR) };
}

/**
 * Vertices (and optionally triangle indices) of a mesh in the body's space,
 * matching Babylon's Havok plugin: the mesh's absolute scaling is baked in
 * (physics bodies are rigid and cannot scale), and with includeChildMeshes the
 * child meshes without their own physics body are added in place.
 */
export function collectMeshGeometry(
  mesh: AbstractMesh, includeChildMeshes: boolean, withIndices: boolean,
): { vertices: Float32Array; indices?: Uint32Array } | null {
  const parts: Array<{ positions: ArrayLike<number>; indices: ArrayLike<number> | null; transform: Matrix | null }> = [];

  mesh.computeWorldMatrix(true);
  const s = mesh.absoluteScaling;
  const rootScaled = Math.abs(s.x - 1) < EPS && Math.abs(s.y - 1) < EPS && Math.abs(s.z - 1) < EPS
    ? null
    : Matrix.Scaling(s.x, s.y, s.z);

  const sourceOf = (m: AbstractMesh): AbstractMesh => (m instanceof InstancedMesh ? m.sourceMesh : m);
  const addMesh = (m: AbstractMesh, transform: Matrix | null) => {
    const src = sourceOf(m);
    const positions = src.getVerticesData('position');
    if (!positions) return;
    parts.push({ positions, indices: withIndices ? src.getIndices() : null, transform });
  };

  if (mesh instanceof Mesh || mesh instanceof InstancedMesh) addMesh(mesh, rootScaled);

  if (includeChildMeshes) {
    const worldToRootScaled = mesh.computeWorldMatrix().clone().invert().multiply(rootScaled ?? Matrix.Identity());
    for (const child of mesh.getChildMeshes(false)) {
      if ((child as { physicsBody?: unknown }).physicsBody) continue; // has its own collider
      if (!(child instanceof Mesh || child instanceof InstancedMesh)) continue;
      addMesh(child, child.computeWorldMatrix(true).multiply(worldToRootScaled));
    }
  }

  if (parts.length === 0) return null;
  if (withIndices && parts.some((p) => !p.indices)) return null;

  let vCount = 0, iCount = 0;
  for (const p of parts) { vCount += p.positions.length; iCount += p.indices?.length ?? 0; }
  const vertices = new Float32Array(vCount);
  const indices = withIndices ? new Uint32Array(iCount) : undefined;
  let vOff = 0, iOff = 0;
  const tmp = new Vector3();
  for (const p of parts) {
    const base = vOff / 3;
    for (let i = 0; i < p.positions.length; i += 3) {
      if (p.transform) {
        Vector3.TransformCoordinatesFromFloatsToRef(p.positions[i], p.positions[i + 1], p.positions[i + 2], p.transform, tmp);
        vertices[vOff++] = tmp.x; vertices[vOff++] = tmp.y; vertices[vOff++] = tmp.z;
      } else {
        vertices[vOff++] = p.positions[i]; vertices[vOff++] = p.positions[i + 1]; vertices[vOff++] = p.positions[i + 2];
      }
    }
    if (indices && p.indices) {
      for (let i = 0; i < p.indices.length; i++) indices[iOff++] = p.indices[i] + base;
    }
  }
  return indices ? { vertices, indices } : { vertices };
}

/**
 * Heights in the column-major layout Rapier's heightfield expects
 * (index = xSample * numSamplesZ + zSample, z increasing).
 */
function heightfieldFromOptions(options: PhysicsShapeParameters): ShapeDescriptor | null {
  if (options.groundMesh) {
    const gm = options.groundMesh as unknown as {
      _subdivisionsX?: number; subdivisionsX?: number; _subdivisionsY?: number; subdivisionsY?: number;
      getVerticesData(kind: string): ArrayLike<number> | null;
      getBoundingInfo(): { boundingBox: { minimum: Vec3; maximum: Vec3 } };
    };
    const numX = (gm._subdivisionsX ?? gm.subdivisionsX ?? 1) + 1;
    const numZ = (gm._subdivisionsY ?? gm.subdivisionsY ?? 1) + 1;
    const positions = gm.getVerticesData('position');
    if (!positions) return null;
    const heights = new Float32Array(numX * numZ);
    for (let z = 0; z < numZ; z++) {
      for (let x = 0; x < numX; x++) {
        const bjsRow = (numZ - 1) - z; // Babylon ground row 0 is max Z
        heights[x * numZ + z] = positions[(bjsRow * numX + x) * 3 + 1];
      }
    }
    const bb = gm.getBoundingInfo().boundingBox;
    return {
      type: 'heightfield',
      params: { heights, numSamplesX: numX, numSamplesZ: numZ, sizeX: bb.maximum.x - bb.minimum.x, sizeZ: bb.maximum.z - bb.minimum.z },
    };
  }

  const data = options.heightFieldData;
  const numX = options.numHeightFieldSamplesX;
  const numZ = options.numHeightFieldSamplesZ;
  if (!data || !numX || !numZ || data.length < numX * numZ) return null;
  // Babylon's layout (as Babylon builds it from a ground mesh for Havok):
  // row-major, one row per z sample starting at max Z, x increasing along a row.
  const heights = new Float32Array(numX * numZ);
  for (let z = 0; z < numZ; z++) {
    for (let x = 0; x < numX; x++) {
      heights[x * numZ + z] = data[(numZ - 1 - z) * numX + x];
    }
  }
  return {
    type: 'heightfield',
    params: { heights, numSamplesX: numX, numSamplesZ: numZ, sizeX: options.heightFieldSizeX ?? 1, sizeZ: options.heightFieldSizeZ ?? 1 },
  };
}

/**
 * Resolve a Babylon shape type and its parameters. Returns null when the shape
 * cannot be built (no mesh, missing heightfield data) and for containers, whose
 * children are resolved one by one by the caller.
 */
export function resolveShape(type: PhysicsShapeType, options: PhysicsShapeParameters): ResolvedShape | null {
  switch (type) {
    case PhysicsShapeType.BOX: {
      const ext = options.extents ?? new Vector3(1, 1, 1);
      return withPose(
        { type: 'box', params: { halfExtents: { x: ext.x / 2, y: ext.y / 2, z: ext.z / 2 } } },
        options.center, options.rotation,
      );
    }
    case PhysicsShapeType.SPHERE:
      return withPose({ type: 'sphere', params: { radius: options.radius ?? 0.5 } }, options.center);
    case PhysicsShapeType.CAPSULE:
    case PhysicsShapeType.CYLINDER: {
      const a = options.pointA ?? new Vector3(0, 0, 0);
      const b = options.pointB ?? new Vector3(0, 1, 0);
      const halfHeight = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / 2;
      const radius = options.radius ?? 0.5;
      const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
      return withPose(
        { type: type === PhysicsShapeType.CAPSULE ? 'capsule' : 'cylinder', params: { halfHeight, radius } },
        center, rotationFromYTo(a, b),
      );
    }
    case PhysicsShapeType.MESH:
    case PhysicsShapeType.CONVEX_HULL: {
      if (!options.mesh) return null;
      const isMesh = type === PhysicsShapeType.MESH;
      const geo = collectMeshGeometry(options.mesh, !!options.includeChildMeshes, isMesh);
      if (!geo) return null;
      return isMesh
        ? { descriptor: { type: 'mesh', params: { vertices: geo.vertices, indices: geo.indices! } } }
        : { descriptor: { type: 'convex_hull', params: { vertices: geo.vertices } } };
    }
    case PhysicsShapeType.HEIGHTFIELD: {
      const descriptor = heightfieldFromOptions(options);
      return descriptor ? { descriptor } : null;
    }
    default:
      return null;
  }
}

/** Build a Rapier collider description (unposed) for a resolved descriptor. */
export function colliderDescFromDescriptor(rapier: typeof RAPIER, desc: ShapeDescriptor): RAPIER.ColliderDesc | null {
  const p = desc.params as Record<string, any>;
  switch (desc.type) {
    case 'box': return rapier.ColliderDesc.cuboid(p.halfExtents.x, p.halfExtents.y, p.halfExtents.z);
    case 'sphere': return rapier.ColliderDesc.ball(p.radius);
    case 'capsule': return rapier.ColliderDesc.capsule(p.halfHeight, p.radius);
    case 'cylinder': return rapier.ColliderDesc.cylinder(p.halfHeight, p.radius);
    case 'mesh': return rapier.ColliderDesc.trimesh(p.vertices, p.indices);
    case 'convex_hull': return rapier.ColliderDesc.convexHull(p.vertices);
    case 'heightfield':
      return rapier.ColliderDesc.heightfield(
        p.numSamplesZ - 1, p.numSamplesX - 1, p.heights,
        new rapier.Vector3(p.sizeX, 1, p.sizeZ),
        rapier.HeightFieldFlags.FIX_INTERNAL_EDGES,
      );
    default: return null;
  }
}
