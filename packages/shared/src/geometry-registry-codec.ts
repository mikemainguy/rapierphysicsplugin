import { ByteReader, encodeBytes, fnv1a32Hex, readLeadingString, readStringAt, readVertexData, vertexDataChunks, writeVertexData } from './byte-codec.js';

/**
 * Geometry Registry wire format — content-hash deduplication for mesh geometry.
 *
 * GEOMETRY_DEF (0x04) — sent once per unique geometry:
 *   [opcode: u8 = 0x04]
 *   [hashLength: u8] [hash: utf8]
 *   [flags: u8] [vertexCount: u32 LE] [indexCount: u32 LE]
 *   [positions: Float32Array]   -- vertexCount × 3 floats (always)
 *   [normals: Float32Array]     -- vertexCount × 3 floats (if flag bit 0)
 *   [uvs: Float32Array]         -- vertexCount × 2 floats (if flag bit 1)
 *   [colors: Float32Array]      -- vertexCount × 4 floats (if flag bit 2)
 *   [indices: Uint32Array]      -- indexCount uint32s
 *
 * MESH_REF (0x05) — sent per body (~small):
 *   [opcode: u8 = 0x05]
 *   [bodyIdLength: u8] [bodyId: utf8]
 *   [hashLength: u8] [geometryHash: utf8]
 *   [materialHashLength: u8] [materialHash: utf8]
 */

export const OPCODE_GEOMETRY_DEF = 0x04;
export const OPCODE_MESH_REF = 0x05;

export interface GeometryDefData {
  hash: string;
  positions: Float32Array;
  normals?: Float32Array;
  uvs?: Float32Array;
  colors?: Float32Array;
  indices: Uint32Array;
}

export interface MeshRefData {
  bodyId: string;
  geometryHash: string;
  materialHash: string;
}

/**
 * Compute a content hash over all vertex attribute bytes + index bytes.
 * Format: "{vertexCount}-{indexCount}-{hex8}"
 */
export function computeGeometryHash(
  positions: Float32Array,
  normals: Float32Array | undefined,
  uvs: Float32Array | undefined,
  colors: Float32Array | undefined,
  indices: Uint32Array,
): string {
  const hex = fnv1a32Hex(...vertexDataChunks({ positions, normals, uvs, colors, indices }));
  return `${positions.length / 3}-${indices.length}-${hex}`;
}

// --- GEOMETRY_DEF encode/decode ---

export function encodeGeometryDef(
  hash: string,
  positions: Float32Array,
  normals: Float32Array | undefined,
  uvs: Float32Array | undefined,
  colors: Float32Array | undefined,
  indices: Uint32Array,
): Uint8Array {
  return encodeBytes((w) => {
    w.u8(OPCODE_GEOMETRY_DEF).str(hash);
    writeVertexData(w, { positions, normals, uvs, colors, indices });
  });
}

export function decodeGeometryDef(data: Uint8Array): GeometryDefData {
  const r = new ByteReader(data);
  return { hash: r.str(), ...readVertexData(r) };
}

// --- MESH_REF encode/decode ---

export function encodeMeshRef(
  bodyId: string,
  geometryHash: string,
  materialHash: string,
): Uint8Array {
  return encodeBytes((w) => w.u8(OPCODE_MESH_REF).str(bodyId).str(geometryHash).str(materialHash));
}

export function decodeMeshRef(data: Uint8Array): MeshRefData {
  const r = new ByteReader(data);
  return { bodyId: r.str(), geometryHash: r.str(), materialHash: r.str() };
}

// --- Header readers (for server routing without decoding the vertex data) ---

/** Read just the hash from a GEOMETRY_DEF header. */
export const readHashFromGeometryDef = readLeadingString;

/** Read just the bodyId from a MESH_REF header. */
export const readBodyIdFromMeshRef = readLeadingString;

/** Read just the geometry hash from a MESH_REF (skip the bodyId). */
export function readGeometryHashFromMeshRef(data: Uint8Array): string {
  return readStringAt(data, 1);
}

/** Read just the material hash from a MESH_REF (skip the bodyId and geometry hash). */
export function readMaterialHashFromMeshRef(data: Uint8Array): string {
  return readStringAt(data, 2);
}
