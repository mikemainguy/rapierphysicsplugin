import type RAPIER from '@dimforge/rapier3d-compat';
import { PhysicsShapeType } from '@babylonjs/core';
import type { PhysicsBody } from '@babylonjs/core';
import type { Vec3, Quat } from '@rapierphysicsplugin/shared';
import type { RapierPluginState } from './types.js';
import { composePose } from './shape-resolve.js';
import { rotate } from '@rapierphysicsplugin/shared';

type Geo = { positions: Float32Array; indices: Uint32Array };
type GeoResult = Geo | {};

/**
 * Debug geometry of a body's collision shape in body space (what Babylon's
 * PhysicsViewer draws). Built from each shape's description and its offset in
 * the body, so shapes with a centre, rotation or capsule axis, and container
 * children, are drawn where they collide. Always returns fresh arrays.
 */
export function getBodyGeometry(state: RapierPluginState, body: PhysicsBody): GeoResult {
  const shape = state.bodyToShape.get(body);
  if (!shape) return {};
  const colliders = state.bodyToColliders.get(body) ?? [];

  const parts: Geo[] = [];
  const addPart = (desc: RAPIER.ColliderDesc, t: Vec3, r: Quat, collider?: RAPIER.Collider) => {
    const geo = geometryFromShape(state.rapier, desc.shape, collider);
    if (geo) parts.push(transformGeo(geo, t, r));
  };

  if (state.shapeTypeMap.get(shape) === PhysicsShapeType.CONTAINER) {
    let k = 0; // colliders are created in child order, skipping children without a description
    for (const entry of state.compoundChildren.get(shape) ?? []) {
      const desc = state.shapeToColliderDesc.get(entry.child);
      if (!desc) continue;
      const pose = composePose(entry.translation, entry.rotation, desc.translation, desc.rotation);
      addPart(desc, pose.translation, pose.rotation, colliders[k++]);
    }
  } else {
    const desc = state.shapeToColliderDesc.get(shape);
    if (desc) addPart(desc, desc.translation, desc.rotation, colliders[0]);
  }
  return mergeGeo(parts);
}

/**
 * Geometry of a Rapier shape centred on its own origin. A convex hull's
 * triangles come from the built collider when one is given; without it only
 * the hull's input points are returned (enough for bounds).
 */
export function geometryFromShape(rapier: typeof RAPIER, shape: RAPIER.Shape, collider?: RAPIER.Collider): Geo | null {
  switch (shape.type) {
    case rapier.ShapeType.Cuboid:
      return boxGeo((shape as RAPIER.Cuboid).halfExtents);
    case rapier.ShapeType.Ball:
      return sphereGeo((shape as RAPIER.Ball).radius);
    case rapier.ShapeType.Capsule: {
      const c = shape as RAPIER.Capsule;
      return capsuleGeo(c.radius, c.halfHeight);
    }
    case rapier.ShapeType.Cylinder: {
      const c = shape as RAPIER.Cylinder;
      return cylinderGeo(c.radius, c.halfHeight);
    }
    case rapier.ShapeType.ConvexPolyhedron: {
      const verts = collider?.vertices();
      const idx = collider?.indices();
      if (verts && idx && verts.length > 0 && idx.length > 0) return { positions: new Float32Array(verts), indices: new Uint32Array(idx) };
      return { positions: new Float32Array((shape as RAPIER.ConvexPolyhedron).vertices), indices: new Uint32Array(0) };
    }
    case rapier.ShapeType.TriMesh: {
      const m = shape as RAPIER.TriMesh;
      return { positions: new Float32Array(m.vertices), indices: new Uint32Array(m.indices) };
    }
    case rapier.ShapeType.HeightField: {
      const h = shape as RAPIER.Heightfield;
      return heightfieldGeo(h.heights, h.nrows, h.ncols, h.scale.x, h.scale.z);
    }
    default:
      return null;
  }
}

function transformGeo(geo: Geo, t: Vec3, r: Quat): Geo {
  const identity = r.x === 0 && r.y === 0 && r.z === 0;
  const p = geo.positions;
  for (let i = 0; i < p.length; i += 3) {
    let v = { x: p[i], y: p[i + 1], z: p[i + 2] };
    if (!identity) v = rotate(r, v);
    p[i] = v.x + t.x; p[i + 1] = v.y + t.y; p[i + 2] = v.z + t.z;
  }
  return geo;
}

function mergeGeo(parts: Geo[]): GeoResult {
  if (parts.length === 0) return {};
  if (parts.length === 1) return parts[0];
  let totalV = 0, totalI = 0;
  for (const g of parts) { totalV += g.positions.length; totalI += g.indices.length; }
  const positions = new Float32Array(totalV);
  const indices = new Uint32Array(totalI);
  let vOff = 0, iOff = 0;
  for (const g of parts) {
    const base = vOff / 3;
    positions.set(g.positions, vOff);
    for (let j = 0; j < g.indices.length; j++) indices[iOff + j] = g.indices[j] + base;
    vOff += g.positions.length;
    iOff += g.indices.length;
  }
  return { positions, indices };
}

export function boxGeo(he: Vec3): Geo {
  const hx = he.x, hy = he.y, hz = he.z;
  const positions = new Float32Array([
    -hx, -hy, -hz,   hx, -hy, -hz,   hx,  hy, -hz,  -hx,  hy, -hz,
    -hx, -hy,  hz,   hx, -hy,  hz,   hx,  hy,  hz,  -hx,  hy,  hz,
  ]);
  const indices = new Uint32Array([
    4, 5, 6,  4, 6, 7,   // +z
    1, 0, 3,  1, 3, 2,   // -z
    5, 1, 2,  5, 2, 6,   // +x
    0, 4, 7,  0, 7, 3,   // -x
    3, 7, 6,  3, 6, 2,   // +y
    0, 1, 5,  0, 5, 4,   // -y
  ]);
  return { positions, indices };
}

export function sphereGeo(r: number): Geo {
  const seg = 16, rings = 12;
  const positions = new Float32Array((rings + 1) * (seg + 1) * 3);
  let vi = 0;
  for (let ri = 0; ri <= rings; ri++) {
    const phi = (ri / rings) * Math.PI;
    const sp = Math.sin(phi), cp = Math.cos(phi);
    for (let si = 0; si <= seg; si++) {
      const theta = (si / seg) * Math.PI * 2;
      positions[vi++] = r * sp * Math.cos(theta);
      positions[vi++] = r * cp;
      positions[vi++] = r * sp * Math.sin(theta);
    }
  }
  const indices = new Uint32Array(rings * seg * 6);
  let ii = 0;
  for (let ri = 0; ri < rings; ri++) {
    for (let si = 0; si < seg; si++) {
      const a = ri * (seg + 1) + si;
      const b = a + seg + 1;
      indices[ii++] = a; indices[ii++] = b;     indices[ii++] = a + 1;
      indices[ii++] = a + 1; indices[ii++] = b; indices[ii++] = b + 1;
    }
  }
  return { positions, indices };
}

export function capsuleGeo(r: number, hh: number): Geo {
  const seg = 16, hemiRings = 8;
  const totalRings = hemiRings * 2;
  const positions = new Float32Array((totalRings + 1) * (seg + 1) * 3);
  let vi = 0;
  for (let ri = 0; ri <= totalRings; ri++) {
    const phi = (ri / totalRings) * Math.PI;
    const sp = Math.sin(phi), cp = Math.cos(phi);
    const yOff = ri <= hemiRings ? hh : -hh;
    for (let si = 0; si <= seg; si++) {
      const theta = (si / seg) * Math.PI * 2;
      positions[vi++] = r * sp * Math.cos(theta);
      positions[vi++] = r * cp + yOff;
      positions[vi++] = r * sp * Math.sin(theta);
    }
  }
  const indices = new Uint32Array(totalRings * seg * 6);
  let ii = 0;
  for (let ri = 0; ri < totalRings; ri++) {
    for (let si = 0; si < seg; si++) {
      const a = ri * (seg + 1) + si;
      const b = a + seg + 1;
      indices[ii++] = a; indices[ii++] = b;     indices[ii++] = a + 1;
      indices[ii++] = a + 1; indices[ii++] = b; indices[ii++] = b + 1;
    }
  }
  return { positions, indices };
}

export function cylinderGeo(r: number, hh: number): Geo {
  const seg = 16;
  const positions = new Float32Array((2 + 2 * (seg + 1)) * 3);
  let vi = 0;
  // top center (0)
  positions[vi++] = 0; positions[vi++] = hh; positions[vi++] = 0;
  // top ring (1..seg+1)
  for (let s = 0; s <= seg; s++) {
    const t = (s / seg) * Math.PI * 2;
    positions[vi++] = r * Math.cos(t); positions[vi++] = hh; positions[vi++] = r * Math.sin(t);
  }
  // bottom ring (seg+2..2*seg+2)
  for (let s = 0; s <= seg; s++) {
    const t = (s / seg) * Math.PI * 2;
    positions[vi++] = r * Math.cos(t); positions[vi++] = -hh; positions[vi++] = r * Math.sin(t);
  }
  // bottom center
  positions[vi++] = 0; positions[vi++] = -hh; positions[vi++] = 0;

  const topR = 1, botR = seg + 2, botC = 2 * (seg + 1) + 1;
  const indices = new Uint32Array(seg * 4 * 3);
  let ii = 0;
  for (let s = 0; s < seg; s++) {
    // top cap
    indices[ii++] = 0;        indices[ii++] = topR + s + 1; indices[ii++] = topR + s;
    // bottom cap
    indices[ii++] = botC;     indices[ii++] = botR + s;     indices[ii++] = botR + s + 1;
    // side
    indices[ii++] = topR + s; indices[ii++] = topR + s + 1; indices[ii++] = botR + s;
    indices[ii++] = topR + s + 1; indices[ii++] = botR + s + 1; indices[ii++] = botR + s;
  }
  return { positions, indices };
}

/** Heights are column-major (x sample * (nrows + 1) + z sample); the field is centred on the origin. */
export function heightfieldGeo(heights: Float32Array, nrows: number, ncols: number, sizeX: number, sizeZ: number): Geo {
  const numX = ncols + 1, numZ = nrows + 1;
  const positions = new Float32Array(numX * numZ * 3);
  let vi = 0;
  for (let z = 0; z < numZ; z++) {
    for (let x = 0; x < numX; x++) {
      positions[vi++] = (x / ncols - 0.5) * sizeX;
      positions[vi++] = heights[x * numZ + z];
      positions[vi++] = (z / nrows - 0.5) * sizeZ;
    }
  }
  const indices = new Uint32Array(nrows * ncols * 6);
  let ii = 0;
  for (let z = 0; z < nrows; z++) {
    for (let x = 0; x < ncols; x++) {
      const a = z * numX + x;
      indices[ii++] = a;     indices[ii++] = a + numX; indices[ii++] = a + 1;
      indices[ii++] = a + 1; indices[ii++] = a + numX; indices[ii++] = a + numX + 1;
    }
  }
  return { positions, indices };
}
