/**
 * Building blocks for the hand-laid-out binary messages (geometry, mesh
 * references, textures, materials). Everything is little-endian. A string is
 * one length byte followed by its UTF-8 bytes, so at most 255 bytes long.
 *
 * Internal to this package: the message layouts are documented in the codec
 * files that use it.
 */

import { MAX_ID_BYTES, idTooLongError } from './ids.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface Rgb { r: number; g: number; b: number }

/** The bytes behind a typed array, without copying. */
export function bytesOf(array: ArrayBufferView): Uint8Array {
  return new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
}

/** FNV-1a (32-bit) over the chunks in order, as 8 hex digits. */
export function fnv1a32Hex(...chunks: Uint8Array[]): string {
  let hash = 0x811c9dc5;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      hash ^= chunk[i];
      hash = Math.imul(hash, 0x01000193);
    }
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Appends fields to a buffer. With no buffer it only counts the bytes. */
export class ByteWriter {
  length = 0;
  private readonly view: DataView | null;

  constructor(private readonly out: Uint8Array | null) {
    this.view = out && new DataView(out.buffer);
  }

  u8(value: number): this { this.view?.setUint8(this.length, value); this.length += 1; return this; }
  u32(value: number): this { this.view?.setUint32(this.length, value, true); this.length += 4; return this; }
  f32(value: number): this { this.view?.setFloat32(this.length, value, true); this.length += 4; return this; }
  rgb(color: Rgb): this { return this.f32(color.r).f32(color.g).f32(color.b); }
  bytes(bytes: Uint8Array): this { this.out?.set(bytes, this.length); this.length += bytes.length; return this; }
  /** A typed array's raw bytes, with no length. */
  array(array: ArrayBufferView): this { return this.bytes(bytesOf(array)); }
  /** UTF-8 bytes with no length byte. */
  utf8(text: string): this { return this.bytes(encoder.encode(text)); }
  /** Throws a RangeError for a string over 255 bytes, whose length would not fit its byte. */
  str(text: string): this {
    const bytes = encoder.encode(text);
    if (bytes.length > MAX_ID_BYTES) throw idTooLongError('A string in a binary message', text, bytes.length);
    return this.u8(bytes.length).bytes(bytes);
  }
}

/**
 * Run `write` once to measure and once to fill, so the result is exactly the
 * message: no size sum to keep in step with the writes, no growing, and no
 * second copy of bulk data.
 */
export function encodeBytes(write: (w: ByteWriter) => void): Uint8Array {
  const measure = new ByteWriter(null);
  write(measure);
  const out = new Uint8Array(measure.length);
  write(new ByteWriter(out));
  return out;
}

/** Reads fields in order. Starts after the opcode byte unless told otherwise. */
export class ByteReader {
  private readonly view: DataView;

  constructor(private readonly data: Uint8Array, private pos = 1) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  u8(): number { return this.view.getUint8(this.pos++); }
  u32(): number { const value = this.view.getUint32(this.pos, true); this.pos += 4; return value; }
  f32(): number { const value = this.view.getFloat32(this.pos, true); this.pos += 4; return value; }
  rgb(): Rgb { return { r: this.f32(), g: this.f32(), b: this.f32() }; }
  str(): string {
    const length = this.u8();
    const text = decoder.decode(this.data.subarray(this.pos, this.pos + length));
    this.pos += length;
    return text;
  }
  /** A copy, so it outlives the message and starts on an aligned boundary. */
  bytes(length: number): Uint8Array {
    const copy = this.data.slice(this.pos, this.pos + length);
    this.pos += length;
    return copy;
  }
  f32Array(count: number): Float32Array { return new Float32Array(this.bytes(count * 4).buffer); }
  u32Array(count: number): Uint32Array { return new Uint32Array(this.bytes(count * 4).buffer); }
}

/**
 * The nth string after the opcode (0 is the first), for routing a message
 * without decoding it. Works where the message opens with strings. A message
 * cut short gives an empty string, never a throw: the server calls this on
 * bytes a client sent.
 */
export function readStringAt(data: Uint8Array, index: number): string {
  let offset = 1;
  for (let i = 0; i < index; i++) offset += 1 + data[offset];
  return decoder.decode(data.subarray(offset + 1, offset + 1 + data[offset]));
}

/** The string straight after the opcode. */
export function readLeadingString(data: Uint8Array): string {
  return readStringAt(data, 0);
}

// --- Mesh vertex data, shared by GEOMETRY_DEF and MESH_BINARY ---
//
//   [flags: u8]  bit 0: normals, bit 1: UVs, bit 2: vertex colours
//   [vertexCount: u32] [indexCount: u32]
//   [positions: vertexCount × 3 f32]
//   [normals: vertexCount × 3 f32]   if bit 0
//   [uvs: vertexCount × 2 f32]       if bit 1
//   [colors: vertexCount × 4 f32]    if bit 2
//   [indices: indexCount × u32]

const HAS_NORMALS = 0x01;
const HAS_UVS = 0x02;
const HAS_COLORS = 0x04;

export interface VertexData {
  positions: Float32Array;
  normals?: Float32Array;
  uvs?: Float32Array;
  colors?: Float32Array;
  indices: Uint32Array;
}

/** The arrays that are present, in wire order, as bytes. */
export function vertexDataChunks(v: VertexData): Uint8Array[] {
  return [v.positions, v.normals, v.uvs, v.colors, v.indices].filter((a) => !!a).map((a) => bytesOf(a!));
}

export function writeVertexData(w: ByteWriter, v: VertexData): void {
  w.u8((v.normals ? HAS_NORMALS : 0) | (v.uvs ? HAS_UVS : 0) | (v.colors ? HAS_COLORS : 0));
  w.u32(v.positions.length / 3).u32(v.indices.length);
  for (const chunk of vertexDataChunks(v)) w.bytes(chunk);
}

export function readVertexData(r: ByteReader): VertexData {
  const flags = r.u8();
  const vertexCount = r.u32();
  const indexCount = r.u32();
  return {
    positions: r.f32Array(vertexCount * 3),
    normals: flags & HAS_NORMALS ? r.f32Array(vertexCount * 3) : undefined,
    uvs: flags & HAS_UVS ? r.f32Array(vertexCount * 2) : undefined,
    colors: flags & HAS_COLORS ? r.f32Array(vertexCount * 4) : undefined,
    indices: r.u32Array(indexCount),
  };
}
