import { ByteReader, encodeBytes, readLeadingString, readVertexData, writeVertexData } from './byte-codec.js';

/**
 * Binary wire format for mesh geometry data.
 *
 * Layout:
 *   [opcode: u8 = 0x03]
 *   [bodyIdLength: u8]
 *   [bodyId: utf8 bytes]
 *   [flags: u8]           -- bit 0: has normals, bit 1: has UVs, bit 2: has vertex colors
 *   [vertexCount: u32 LE]
 *   [indexCount: u32 LE]
 *   [positions: Float32Array]   -- vertexCount x 3 floats (always)
 *   [normals: Float32Array]     -- vertexCount x 3 floats (if flag bit 0)
 *   [uvs: Float32Array]         -- vertexCount x 2 floats (if flag bit 1)
 *   [colors: Float32Array]      -- vertexCount x 4 floats (if flag bit 2)
 *   [indices: Uint32Array]      -- indexCount uint32s
 *   [diffuseR: f32, diffuseG: f32, diffuseB: f32]  -- 12 bytes, always
 *   [specularR: f32, specularG: f32, specularB: f32] -- 12 bytes, always
 */

export const OPCODE_MESH_BINARY = 0x03;

export interface MeshBinaryData {
  bodyId: string;
  positions: Float32Array;
  normals?: Float32Array;
  uvs?: Float32Array;
  colors?: Float32Array;
  indices: Uint32Array;
  diffuseColor?: { r: number; g: number; b: number };
  specularColor?: { r: number; g: number; b: number };
}

export function encodeMeshBinary(
  bodyId: string,
  positions: Float32Array,
  normals: Float32Array | undefined,
  uvs: Float32Array | undefined,
  colors: Float32Array | undefined,
  indices: Uint32Array,
  diffuseColor?: { r: number; g: number; b: number },
  specularColor?: { r: number; g: number; b: number },
): Uint8Array {
  return encodeBytes((w) => {
    w.u8(OPCODE_MESH_BINARY).str(bodyId);
    writeVertexData(w, { positions, normals, uvs, colors, indices });
    w.rgb(diffuseColor ?? { r: 0.5, g: 0.5, b: 0.5 }).rgb(specularColor ?? { r: 0.3, g: 0.3, b: 0.3 });
  });
}

export function decodeMeshBinary(data: Uint8Array): MeshBinaryData {
  const r = new ByteReader(data);
  return { bodyId: r.str(), ...readVertexData(r), diffuseColor: r.rgb(), specularColor: r.rgb() };
}

/** Read just the bodyId from a mesh binary header without full decode (for server routing). */
export const readBodyIdFromMeshBinary = readLeadingString;
