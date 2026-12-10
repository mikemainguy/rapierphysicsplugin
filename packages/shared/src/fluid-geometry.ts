import type RAPIER from '@dimforge/rapier3d-compat';
import type { Vec3, Quat } from './types.js';

/**
 * Collider geometry for fluid forces, in the collider's own frame:
 * - sphere: exact formulas;
 * - poly: a closed, outward-wound polygon surface (box, convex hull, triangle
 *   mesh exactly; capsule and cylinder as fine polyhedra whose volume is
 *   corrected to the exact value with `scale`);
 * - samples: points on a grid inside the shape (convex hulls, whose faces
 *   Rapier doesn't expose), each the centre of a small cell;
 * - none: no volume (heightfields, open meshes): drag from the bounding box only.
 */
export type FluidGeometry =
  | { kind: 'sphere'; radius: number; volume: number; dragCoefficient: number; rawVolume: number }
  | {
      kind: 'poly';
      verts: Float64Array; // x, y, z per vertex
      faces: Uint32Array[]; // vertex indices per face, counter-clockwise seen from outside
      normals: Float64Array; // unit outward normal per face
      areas: Float64Array; // area per face
      centroid: Vec3;
      volume: number; // corrected volume
      scale: number; // corrected / polyhedron volume
      /** Capsules and cylinders (axis y): their silhouette has a closed form. */
      revolution?: { radius: number; halfHeight: number; capsule: boolean };
      dragCoefficient: number;
      rawVolume: number;
    }
  | {
      kind: 'samples';
      points: Float64Array; // x, y, z of each cell centre
      cell: number; // cell edge length
      cellVolume: number; // volume / number of points
      verts: Float64Array; // the shape's own vertices, for its surface height
      halfExtents: Vec3; // of the vertices' bounding box, for drag
      centroid: Vec3;
      volume: number;
      dragCoefficient: number;
      rawVolume: number;
    }
  | { kind: 'none'; halfExtents: Vec3; volume: 0; dragCoefficient: number; rawVolume: number };

/** Drag coefficients by shape (subsonic, turbulent): a sphere 0.47, a cube face-on 1.05. */
export const DRAG_COEFFICIENT = { sphere: 0.47, box: 1.05, cylinder: 0.82, capsule: 0.6, other: 1.0 } as const;

const SEGMENTS = 12; // around capsules and cylinders: within 0.6% of the exact submerged volume
const SAMPLES = 12; // grid points per axis for convex hulls
const RINGS = 3; // per capsule hemisphere

export function rotate(q: Quat, v: Vec3): Vec3 {
  const tx = 2 * (q.y * v.z - q.z * v.y);
  const ty = 2 * (q.z * v.x - q.x * v.z);
  const tz = 2 * (q.x * v.y - q.y * v.x);
  return {
    x: v.x + q.w * tx + (q.y * tz - q.z * ty),
    y: v.y + q.w * ty + (q.z * tx - q.x * tz),
    z: v.z + q.w * tz + (q.x * ty - q.y * tx),
  };
}

export function rotateInverse(q: Quat, v: Vec3): Vec3 {
  return rotate({ x: -q.x, y: -q.y, z: -q.z, w: q.w }, v);
}

/** Builds the fluid geometry of a collider's shape. */
export function fluidGeometry(rapier: typeof RAPIER, collider: RAPIER.Collider): FluidGeometry {
  const T = rapier.ShapeType;
  const shape = collider.shape as RAPIER.Shape & Record<string, unknown>;
  const rawVolume = collider.volume();
  switch (shape.type) {
    case T.Ball: {
      const r = shape.radius as number;
      return { kind: 'sphere', radius: r, volume: (4 / 3) * Math.PI * r ** 3, dragCoefficient: DRAG_COEFFICIENT.sphere, rawVolume };
    }
    case T.Cuboid: {
      const h = shape.halfExtents as Vec3;
      return polyFromBox(h, rawVolume);
    }
    case T.Cylinder: {
      const r = shape.radius as number;
      const hh = shape.halfHeight as number;
      return { ...polyFromRings(cylinderRings(r, hh), Math.PI * r * r * 2 * hh, DRAG_COEFFICIENT.cylinder, rawVolume), revolution: { radius: r, halfHeight: hh, capsule: false } } as FluidGeometry;
    }
    case T.Capsule: {
      const r = shape.radius as number;
      const hh = shape.halfHeight as number;
      return { ...polyFromRings(capsuleRings(r, hh), Math.PI * r * r * 2 * hh + (4 / 3) * Math.PI * r ** 3, DRAG_COEFFICIENT.capsule, rawVolume), revolution: { radius: r, halfHeight: hh, capsule: true } } as FluidGeometry;
    }
    case T.ConvexPolyhedron: {
      const vertices = shape.vertices as Float32Array;
      const indices = shape.indices as Uint32Array | null | undefined;
      if (indices && indices.length >= 12) {
        const g = polyFromTriangles(vertices, indices, DRAG_COEFFICIENT.other, rawVolume);
        if (g) return g;
      }
      return samplesFromHull(collider, vertices, rawVolume);
    }
    case T.TriMesh: {
      const vertices = shape.vertices as Float32Array;
      const indices = shape.indices as Uint32Array | null | undefined;
      if (indices && indices.length >= 12) {
        const g = polyFromTriangles(vertices, indices, DRAG_COEFFICIENT.other, rawVolume);
        if (g) return g;
      }
      return noVolume(vertices, rawVolume);
    }
    default:
      return { kind: 'none', halfExtents: { x: 0.5, y: 0.5, z: 0.5 }, volume: 0, dragCoefficient: DRAG_COEFFICIENT.other, rawVolume };
  }
}

/** Grid points inside a convex hull, found with Rapier's point test at the collider's current pose. */
function samplesFromHull(collider: RAPIER.Collider, vertices: Float32Array, rawVolume: number): FluidGeometry {
  const box = noVolume(vertices, rawVolume);
  const h = box.halfExtents;
  const min = { x: Infinity, y: Infinity, z: Infinity };
  for (let i = 0; i < vertices.length; i += 3) {
    min.x = Math.min(min.x, vertices[i]); min.y = Math.min(min.y, vertices[i + 1]); min.z = Math.min(min.z, vertices[i + 2]);
  }
  const cell = (2 * Math.max(h.x, h.y, h.z)) / SAMPLES;
  if (!(cell > 0) || !(rawVolume > 0)) return box;
  const pos = collider.translation();
  const rot = collider.rotation();
  const points: number[] = [];
  const nx = Math.max(1, Math.ceil((2 * h.x) / cell)), ny = Math.max(1, Math.ceil((2 * h.y) / cell)), nz = Math.max(1, Math.ceil((2 * h.z) / cell));
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) {
    const p = { x: min.x + (i + 0.5) * (2 * h.x) / nx, y: min.y + (j + 0.5) * (2 * h.y) / ny, z: min.z + (k + 0.5) * (2 * h.z) / nz };
    const w = rotate(rot, p);
    if (collider.containsPoint({ x: w.x + pos.x, y: w.y + pos.y, z: w.z + pos.z })) points.push(p.x, p.y, p.z);
  }
  const count = points.length / 3;
  if (count === 0) return box;
  const centroid = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < points.length; i += 3) { centroid.x += points[i]; centroid.y += points[i + 1]; centroid.z += points[i + 2]; }
  return {
    kind: 'samples', points: Float64Array.from(points), cell: (2 * h.y) / ny, cellVolume: rawVolume / count,
    verts: Float64Array.from(vertices), halfExtents: h,
    centroid: { x: centroid.x / count, y: centroid.y / count, z: centroid.z / count },
    volume: rawVolume, dragCoefficient: DRAG_COEFFICIENT.other, rawVolume,
  };
}

function noVolume(vertices: Float32Array, rawVolume: number): Extract<FluidGeometry, { kind: 'none' }> {
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (let i = 0; i < vertices.length; i += 3) {
    min.x = Math.min(min.x, vertices[i]); max.x = Math.max(max.x, vertices[i]);
    min.y = Math.min(min.y, vertices[i + 1]); max.y = Math.max(max.y, vertices[i + 1]);
    min.z = Math.min(min.z, vertices[i + 2]); max.z = Math.max(max.z, vertices[i + 2]);
  }
  const halfExtents = vertices.length ? { x: (max.x - min.x) / 2, y: (max.y - min.y) / 2, z: (max.z - min.z) / 2 } : { x: 0, y: 0, z: 0 };
  return { kind: 'none', halfExtents, volume: 0, dragCoefficient: DRAG_COEFFICIENT.other, rawVolume };
}

function polyFromBox(h: Vec3, rawVolume: number): FluidGeometry {
  const verts = new Float64Array(24);
  for (let i = 0; i < 8; i++) {
    verts[i * 3] = i & 1 ? h.x : -h.x;
    verts[i * 3 + 1] = i & 2 ? h.y : -h.y;
    verts[i * 3 + 2] = i & 4 ? h.z : -h.z;
  }
  const faces = [
    [0, 4, 6, 2], [1, 3, 7, 5], // -x, +x
    [0, 1, 5, 4], [2, 6, 7, 3], // -y, +y
    [0, 2, 3, 1], [4, 5, 7, 6], // -z, +z
  ].map((f) => Uint32Array.from(f));
  return finishPoly(verts, faces, 8 * h.x * h.y * h.z, DRAG_COEFFICIENT.box, rawVolume);
}

/** Rings of points along the y axis, bottom to top; a ring of one point is a pole. */
type Ring = { y: number; r: number };

function cylinderRings(r: number, hh: number): Ring[] {
  return [{ y: -hh, r: 0 }, { y: -hh, r }, { y: hh, r }, { y: hh, r: 0 }];
}

function capsuleRings(r: number, hh: number): Ring[] {
  const rings: Ring[] = [{ y: -hh - r, r: 0 }];
  for (let i = 1; i <= RINGS; i++) {
    const a = -Math.PI / 2 + (i / RINGS) * (Math.PI / 2);
    rings.push({ y: -hh + r * Math.sin(a), r: r * Math.cos(a) });
  }
  for (let i = 0; i < RINGS; i++) {
    const a = (i / RINGS) * (Math.PI / 2);
    rings.push({ y: hh + r * Math.sin(a), r: r * Math.cos(a) });
  }
  rings.push({ y: hh + r, r: 0 });
  return rings;
}

/** A closed surface of revolution: rings joined by quads, poles by triangles. */
function polyFromRings(rings: Ring[], exactVolume: number, dragCoefficient: number, rawVolume: number): FluidGeometry {
  const points: number[] = [];
  const start: number[] = [];
  for (const ring of rings) {
    start.push(points.length / 3);
    if (ring.r === 0) points.push(0, ring.y, 0);
    else for (let s = 0; s < SEGMENTS; s++) {
      const a = (s / SEGMENTS) * 2 * Math.PI;
      points.push(ring.r * Math.cos(a), ring.y, -ring.r * Math.sin(a));
    }
  }
  const faces: Uint32Array[] = [];
  for (let k = 0; k + 1 < rings.length; k++) {
    const lower = rings[k];
    const upper = rings[k + 1];
    for (let s = 0; s < SEGMENTS; s++) {
      const s1 = (s + 1) % SEGMENTS;
      // Counter-clockwise seen from outside: around +y the angle increases towards -z.
      if (lower.r === 0) faces.push(Uint32Array.of(start[k], start[k + 1] + s, start[k + 1] + s1));
      else if (upper.r === 0) faces.push(Uint32Array.of(start[k] + s, start[k + 1], start[k] + s1));
      else faces.push(Uint32Array.of(start[k] + s, start[k + 1] + s, start[k + 1] + s1, start[k] + s1));
    }
  }
  return finishPoly(Float64Array.from(points), faces, exactVolume, dragCoefficient, rawVolume);
}

function polyFromTriangles(vertices: Float32Array, indices: Uint32Array, dragCoefficient: number, rawVolume: number): FluidGeometry | null {
  const faces: Uint32Array[] = [];
  for (let i = 0; i + 2 < indices.length; i += 3) faces.push(Uint32Array.of(indices[i], indices[i + 1], indices[i + 2]));
  const verts = Float64Array.from(vertices);
  let g = finishPoly(verts, faces, NaN, dragCoefficient, rawVolume);
  if (g.kind !== 'poly') return null;
  if (g.volume < 0) {
    for (const f of faces) f.reverse(); // wound inwards
    g = finishPoly(verts, faces, NaN, dragCoefficient, rawVolume);
  }
  // An open surface (a single plane, terrain) encloses no real volume.
  if (g.kind !== 'poly' || !(g.volume > 1e-9)) return null;
  return g;
}

function finishPoly(verts: Float64Array, faces: Uint32Array[], exactVolume: number, dragCoefficient: number, rawVolume: number): FluidGeometry {
  const normals = new Float64Array(faces.length * 3);
  const areas = new Float64Array(faces.length);
  faces.forEach((f, i) => {
    // Newell's method: area-weighted normal of a planar polygon.
    let nx = 0, ny = 0, nz = 0;
    for (let k = 0; k < f.length; k++) {
      const a = f[k] * 3, b = f[(k + 1) % f.length] * 3;
      nx += (verts[a + 1] - verts[b + 1]) * (verts[a + 2] + verts[b + 2]);
      ny += (verts[a + 2] - verts[b + 2]) * (verts[a] + verts[b]);
      nz += (verts[a] - verts[b]) * (verts[a + 1] + verts[b + 1]);
    }
    const len = Math.hypot(nx, ny, nz);
    areas[i] = len / 2;
    if (len > 0) { normals[i * 3] = nx / len; normals[i * 3 + 1] = ny / len; normals[i * 3 + 2] = nz / len; }
  });
  const whole = clipVolume(verts, faces, Infinity, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 0);
  const polyVolume = whole.volume;
  const volume = Number.isNaN(exactVolume) ? polyVolume : exactVolume;
  return {
    kind: 'poly', verts, faces, normals, areas,
    centroid: whole.centroid, volume, scale: polyVolume !== 0 ? volume / polyVolume : 1, dragCoefficient, rawVolume,
  };
}

/**
 * Volume and centroid of the part of a closed polygon surface (posed at
 * `position`/`rotation`) below the plane y = level. Each face is clipped to
 * the half-space; with the reference point on the plane, the missing cap adds
 * nothing to the divergence-theorem sums, so this holds for any closed,
 * outward-wound surface, convex or not.
 */
let scratch = new Float64Array(0);
const poly: number[] = [];

export function clipVolume(
  verts: Float64Array,
  faces: Uint32Array[],
  level: number,
  position: Vec3,
  rotation: Quat,
  refY: number,
): { volume: number; centroid: Vec3 } {
  // Rotation matrix, then the vertices in world space (into a reused buffer).
  const { x, y, z, w } = rotation;
  const m00 = 1 - 2 * (y * y + z * z), m01 = 2 * (x * y - z * w), m02 = 2 * (x * z + y * w);
  const m10 = 2 * (x * y + z * w), m11 = 1 - 2 * (x * x + z * z), m12 = 2 * (y * z - x * w);
  const m20 = 2 * (x * z - y * w), m21 = 2 * (y * z + x * w), m22 = 1 - 2 * (x * x + y * y);
  if (scratch.length < verts.length) scratch = new Float64Array(verts.length);
  const world = scratch;
  for (let i = 0; i < verts.length; i += 3) {
    const vx = verts[i], vy = verts[i + 1], vz = verts[i + 2];
    world[i] = m00 * vx + m01 * vy + m02 * vz + position.x;
    world[i + 1] = m10 * vx + m11 * vy + m12 * vz + position.y;
    world[i + 2] = m20 * vx + m21 * vy + m22 * vz + position.z;
  }
  const px = position.x, py = Number.isFinite(level) ? level : refY, pz = position.z;
  let v6 = 0, cx = 0, cy = 0, cz = 0;
  for (const f of faces) {
    poly.length = 0;
    for (let k = 0; k < f.length; k++) {
      const a = f[k] * 3, b = f[(k + 1) % f.length] * 3;
      const ay = world[a + 1], by = world[b + 1];
      const aIn = ay <= level, bIn = by <= level;
      if (aIn) poly.push(world[a], ay, world[a + 2]);
      if (aIn !== bIn) {
        const t = (level - ay) / (by - ay);
        poly.push(world[a] + t * (world[b] - world[a]), level, world[a + 2] + t * (world[b + 2] - world[a + 2]));
      }
    }
    const n = poly.length / 3;
    if (n < 3) continue;
    const ax = poly[0] - px, ay = poly[1] - py, az = poly[2] - pz;
    for (let k = 1; k + 1 < n; k++) {
      const bx = poly[k * 3] - px, by = poly[k * 3 + 1] - py, bz = poly[k * 3 + 2] - pz;
      const qx = poly[k * 3 + 3] - px, qy = poly[k * 3 + 4] - py, qz = poly[k * 3 + 5] - pz;
      const d = ax * (by * qz - bz * qy) - ay * (bx * qz - bz * qx) + az * (bx * qy - by * qx);
      v6 += d;
      cx += d * (ax + bx + qx);
      cy += d * (ay + by + qy);
      cz += d * (az + bz + qz);
    }
  }
  const volume = v6 / 6;
  if (Math.abs(v6) < 1e-15) return { volume: 0, centroid: { x: px, y: py, z: pz } };
  return { volume, centroid: { x: px + cx / (4 * v6), y: py + cy / (4 * v6), z: pz + cz / (4 * v6) } };
}

/** Volume and world centroid of a collider's geometry below y = level. */
export function submerged(g: FluidGeometry, position: Vec3, rotation: Quat, level: number): { volume: number; centroid: Vec3 } {
  if (g.kind === 'none' || g.volume <= 0) return { volume: 0, centroid: position };
  if (g.kind === 'sphere') {
    const r = g.radius;
    const d = Math.min(2 * r, Math.max(0, level - (position.y - r)));
    if (d <= 0) return { volume: 0, centroid: position };
    const volume = (Math.PI * d * d * (3 * r - d)) / 3;
    // Centroid of a spherical cap of height d, measured from the sphere's centre.
    const offset = d >= 2 * r ? 0 : (3 * (2 * r - d) ** 2) / (4 * (3 * r - d));
    return { volume, centroid: { x: position.x, y: position.y - offset, z: position.z } };
  }
  if (g.kind === 'samples') return submergedSamples(g, position, rotation, level);
  const worldCentroid = (): Vec3 => {
    const c = rotate(rotation, g.centroid);
    return { x: c.x + position.x, y: c.y + position.y, z: c.z + position.z };
  };
  // Fast paths: wholly above or below the surface (bounding sphere around the frame origin).
  const radius = boundingRadius(g);
  if (position.y - radius >= level) return { volume: 0, centroid: position };
  if (position.y + radius <= level) return { volume: g.volume, centroid: worldCentroid() };
  const part = clipVolume(g.verts, g.faces, level, position, rotation, level);
  return { volume: Math.max(0, part.volume * g.scale), centroid: part.centroid };
}

function submergedSamples(g: Extract<FluidGeometry, { kind: 'samples' }>, position: Vec3, rotation: Quat, level: number): { volume: number; centroid: Vec3 } {
  let weight = 0, cx = 0, cy = 0, cz = 0;
  const half = g.cell / 2;
  for (let i = 0; i < g.points.length; i += 3) {
    const w = rotate(rotation, { x: g.points[i], y: g.points[i + 1], z: g.points[i + 2] });
    const y = w.y + position.y;
    // The share of this point's cell below the surface, as if the cell were level.
    const f = Math.min(1, Math.max(0, (level - (y - half)) / g.cell));
    if (f <= 0) continue;
    weight += f;
    cx += f * (w.x + position.x);
    cy += f * (f < 1 ? level - (f * g.cell) / 2 : y);
    cz += f * (w.z + position.z);
  }
  if (weight === 0) return { volume: 0, centroid: position };
  return { volume: weight * g.cellVolume, centroid: { x: cx / weight, y: cy / weight, z: cz / weight } };
}

const radiusCache = new WeakMap<object, number>();
function boundingRadius(g: Extract<FluidGeometry, { kind: 'poly' }>): number {
  let r = radiusCache.get(g);
  if (r === undefined) {
    r = 0;
    for (let i = 0; i < g.verts.length; i += 3) r = Math.max(r, Math.hypot(g.verts[i], g.verts[i + 1], g.verts[i + 2]));
    radiusCache.set(g, r);
  }
  return r;
}

/** The highest point of a collider's geometry in the world (a fluid region's surface). */
export function topY(g: FluidGeometry, position: Vec3, rotation: Quat): number {
  if (g.kind === 'sphere') return position.y + g.radius;
  if (g.kind === 'none') {
    const h = g.halfExtents;
    let top = -Infinity;
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      top = Math.max(top, rotate(rotation, { x: sx * h.x, y: sy * h.y, z: sz * h.z }).y);
    }
    return position.y + top;
  }
  let top = -Infinity;
  for (let i = 0; i < g.verts.length; i += 3) {
    top = Math.max(top, rotate(rotation, { x: g.verts[i], y: g.verts[i + 1], z: g.verts[i + 2] }).y);
  }
  return position.y + top;
}

/** Area of a collider's silhouette seen along the unit direction `dir` (world). */
export function projectedArea(g: FluidGeometry, rotation: Quat, dir: Vec3): number {
  if (g.kind === 'sphere') return Math.PI * g.radius * g.radius;
  const d = rotateInverse(rotation, dir);
  if (g.kind === 'none' || g.kind === 'samples') {
    const h = g.halfExtents;
    return 4 * (Math.abs(d.x) * h.y * h.z + Math.abs(d.y) * h.x * h.z + Math.abs(d.z) * h.x * h.y);
  }
  if (g.revolution) {
    // Along the axis a disc; across it a rectangle (plus a disc for the capsule's ends).
    const { radius: r, halfHeight: hh, capsule } = g.revolution;
    const c = Math.min(1, Math.abs(d.y));
    const side = 4 * r * hh * Math.sqrt(1 - c * c);
    return side + Math.PI * r * r * (capsule ? 1 : c);
  }
  // A convex surface's silhouette is half the sum of |n·d| × area over its faces.
  let a = 0;
  for (let i = 0; i < g.areas.length; i++) {
    a += Math.abs(g.normals[i * 3] * d.x + g.normals[i * 3 + 1] * d.y + g.normals[i * 3 + 2] * d.z) * g.areas[i];
  }
  return a / 2;
}
