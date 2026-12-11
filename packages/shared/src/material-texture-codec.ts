import { ByteReader, encodeBytes, fnv1a32Hex, readLeadingString } from './byte-codec.js';
import type { Rgb } from './byte-codec.js';

/**
 * Material & Texture Registry wire format — content-hash deduplication.
 *
 * TEXTURE_DEF (0x07) — sent once per unique texture:
 *   [opcode: u8 = 0x07]
 *   [hashLength: u8] [hash: utf8]
 *   [dataLength: u32 LE]
 *   [imageData: raw bytes (PNG/JPG)]
 *
 * MATERIAL_DEF (0x06) — sent once per unique StandardMaterial:
 *   [opcode: u8 = 0x06]
 *   [hashLength: u8] [hash: utf8]
 *   [diffuseRGB: 3×f32] [specularRGB: 3×f32] [emissiveRGB: 3×f32] [ambientRGB: 3×f32]
 *   [alpha: f32] [specularPower: f32]
 *   [textureFlags: u8]
 *     bit 0: diffuseTexture   → [hashLen: u8] [hash: utf8]
 *     bit 1: normalTexture    → [hashLen: u8] [hash: utf8]
 *     bit 2: specularTexture  → [hashLen: u8] [hash: utf8]
 *     bit 3: emissiveTexture  → [hashLen: u8] [hash: utf8]
 *
 * PBR_MATERIAL_DEF (0x08) — sent once per unique PBRMaterial:
 *   [opcode: u8 = 0x08]
 *   [hashLen: u8] [hash: utf8]
 *   [albedoRGB: 3×f32] [reflectivityRGB: 3×f32] [emissiveRGB: 3×f32] [ambientRGB: 3×f32]
 *   [alpha: f32] [metallic: f32] [roughness: f32] [microSurface: f32]
 *   [indexOfRefraction: f32] [directIntensity: f32] [environmentIntensity: f32] [specularIntensity: f32]
 *   [textureFlags: u8]
 *     bit 0: albedoTexture       → [hashLen: u8] [hash: utf8]
 *     bit 1: bumpTexture         → [hashLen: u8] [hash: utf8]
 *     bit 2: metallicTexture     → [hashLen: u8] [hash: utf8]
 *     bit 3: reflectivityTexture → [hashLen: u8] [hash: utf8]
 *     bit 4: emissiveTexture     → [hashLen: u8] [hash: utf8]
 *     bit 5: ambientTexture      → [hashLen: u8] [hash: utf8]
 *     bit 6: opacityTexture      → [hashLen: u8] [hash: utf8]
 */

export const OPCODE_MATERIAL_DEF = 0x06;
export const OPCODE_TEXTURE_DEF = 0x07;
export const OPCODE_PBR_MATERIAL_DEF = 0x08;

export interface TextureDefData {
  hash: string;
  imageData: Uint8Array;
}

export interface MaterialDefData {
  hash: string;
  diffuseColor: { r: number; g: number; b: number };
  specularColor: { r: number; g: number; b: number };
  emissiveColor: { r: number; g: number; b: number };
  ambientColor: { r: number; g: number; b: number };
  alpha: number;
  specularPower: number;
  diffuseTextureHash?: string;
  normalTextureHash?: string;
  specularTextureHash?: string;
  emissiveTextureHash?: string;
}

export interface PBRMaterialDefData {
  hash: string;
  albedoColor: { r: number; g: number; b: number };
  reflectivityColor: { r: number; g: number; b: number };
  emissiveColor: { r: number; g: number; b: number };
  ambientColor: { r: number; g: number; b: number };
  alpha: number;
  metallic: number | null;
  roughness: number | null;
  microSurface: number;
  indexOfRefraction: number;
  directIntensity: number;
  environmentIntensity: number;
  specularIntensity: number;
  albedoTextureHash?: string;
  bumpTextureHash?: string;
  metallicTextureHash?: string;
  reflectivityTextureHash?: string;
  emissiveTextureHash?: string;
  ambientTextureHash?: string;
  opacityTextureHash?: string;
}

// --- Content hashes ---

/**
 * Compute a content hash for texture image data.
 * Format: "tex-{dataLength}-{hex8}"
 */
export function computeTextureHash(imageData: Uint8Array): string {
  return `tex-${imageData.byteLength}-${fnv1a32Hex(imageData)}`;
}

/** FNV-1a over the colours and scalars as f32 (null as NaN), then the texture hashes that are set. */
function hashMaterial(colors: Rgb[], scalars: (number | null)[], textureHashes: (string | undefined)[]): string {
  return fnv1a32Hex(encodeBytes((w) => {
    for (const color of colors) w.rgb(color);
    for (const scalar of scalars) w.f32(scalar ?? NaN);
    for (const hash of textureHashes) if (hash) w.utf8(hash);
  }));
}

/**
 * Compute a content hash for material properties.
 * FNV-1a over 56 bytes of color/scalar data + texture hash strings.
 * Format: "mat-{hex8}"
 */
export function computeMaterialHash(
  diffuse: { r: number; g: number; b: number },
  specular: { r: number; g: number; b: number },
  emissive: { r: number; g: number; b: number },
  ambient: { r: number; g: number; b: number },
  alpha: number,
  specularPower: number,
  diffuseTextureHash?: string,
  normalTextureHash?: string,
  specularTextureHash?: string,
  emissiveTextureHash?: string,
): string {
  return 'mat-' + hashMaterial(
    [diffuse, specular, emissive, ambient],
    [alpha, specularPower],
    [diffuseTextureHash, normalTextureHash, specularTextureHash, emissiveTextureHash],
  );
}

/**
 * Compute a content hash for PBR material properties.
 * FNV-1a over 80 bytes of color/scalar data + texture hash strings.
 * Format: "pbr-{hex8}"
 */
export function computePBRMaterialHash(
  albedo: { r: number; g: number; b: number },
  reflectivity: { r: number; g: number; b: number },
  emissive: { r: number; g: number; b: number },
  ambient: { r: number; g: number; b: number },
  alpha: number,
  metallic: number | null,
  roughness: number | null,
  microSurface: number,
  indexOfRefraction: number,
  directIntensity: number,
  environmentIntensity: number,
  specularIntensity: number,
  albedoTextureHash?: string,
  bumpTextureHash?: string,
  metallicTextureHash?: string,
  reflectivityTextureHash?: string,
  emissiveTextureHash?: string,
  ambientTextureHash?: string,
  opacityTextureHash?: string,
): string {
  return 'pbr-' + hashMaterial(
    [albedo, reflectivity, emissive, ambient],
    [alpha, metallic, roughness, microSurface, indexOfRefraction, directIntensity, environmentIntensity, specularIntensity],
    [albedoTextureHash, bumpTextureHash, metallicTextureHash, reflectivityTextureHash, emissiveTextureHash, ambientTextureHash, opacityTextureHash],
  );
}

// --- TEXTURE_DEF encode/decode ---

export function encodeTextureDef(hash: string, imageData: Uint8Array): Uint8Array {
  return encodeBytes((w) => w.u8(OPCODE_TEXTURE_DEF).str(hash).u32(imageData.byteLength).bytes(imageData));
}

export function decodeTextureDef(data: Uint8Array): TextureDefData {
  const r = new ByteReader(data);
  return { hash: r.str(), imageData: r.bytes(r.u32()) };
}

/** Read just the hash from a TEXTURE_DEF header. */
export const readHashFromTextureDef = readLeadingString;

// --- MATERIAL_DEF and PBR_MATERIAL_DEF encode/decode ---

/**
 * The fields of a material message, in wire order: the hash, each colour as
 * three f32, each scalar as one f32, a flags byte with one bit per texture
 * (bit 0 is the first), then the hash of each texture whose bit is set.
 */
interface MaterialLayout<T> {
  opcode: number;
  colors: readonly (keyof T & string)[];
  scalars: readonly (keyof T & string)[];
  /** Scalars that may be null, which travels as NaN. */
  nullable: readonly (keyof T & string)[];
  textures: readonly (keyof T & string)[];
}

const STANDARD_LAYOUT: MaterialLayout<MaterialDefData> = {
  opcode: OPCODE_MATERIAL_DEF,
  colors: ['diffuseColor', 'specularColor', 'emissiveColor', 'ambientColor'],
  scalars: ['alpha', 'specularPower'],
  nullable: [],
  textures: ['diffuseTextureHash', 'normalTextureHash', 'specularTextureHash', 'emissiveTextureHash'],
};

const PBR_LAYOUT: MaterialLayout<PBRMaterialDefData> = {
  opcode: OPCODE_PBR_MATERIAL_DEF,
  colors: ['albedoColor', 'reflectivityColor', 'emissiveColor', 'ambientColor'],
  scalars: [
    'alpha', 'metallic', 'roughness', 'microSurface',
    'indexOfRefraction', 'directIntensity', 'environmentIntensity', 'specularIntensity',
  ],
  nullable: ['metallic', 'roughness'],
  textures: [
    'albedoTextureHash', 'bumpTextureHash', 'metallicTextureHash', 'reflectivityTextureHash',
    'emissiveTextureHash', 'ambientTextureHash', 'opacityTextureHash',
  ],
};

function encodeMaterial<T extends { hash: string }>(layout: MaterialLayout<T>, material: T): Uint8Array {
  const fields = material as Record<string, any>;
  let textureFlags = 0;
  layout.textures.forEach((key, bit) => { if (fields[key]) textureFlags |= 1 << bit; });

  return encodeBytes((w) => {
    w.u8(layout.opcode).str(material.hash);
    for (const key of layout.colors) w.rgb(fields[key]);
    for (const key of layout.scalars) w.f32(layout.nullable.includes(key) ? fields[key] ?? NaN : fields[key]);
    w.u8(textureFlags);
    for (const key of layout.textures) if (fields[key]) w.str(fields[key]);
  });
}

function decodeMaterial<T>(layout: MaterialLayout<T>, data: Uint8Array): T {
  const r = new ByteReader(data);
  const fields: Record<string, unknown> = { hash: r.str() };
  for (const key of layout.colors) fields[key] = r.rgb();
  for (const key of layout.scalars) {
    const value = r.f32();
    fields[key] = layout.nullable.includes(key) && Number.isNaN(value) ? null : value;
  }
  const textureFlags = r.u8();
  layout.textures.forEach((key, bit) => { if (textureFlags & (1 << bit)) fields[key] = r.str(); });
  return fields as T;
}

export function encodeMaterialDef(material: MaterialDefData): Uint8Array {
  return encodeMaterial(STANDARD_LAYOUT, material);
}

export function decodeMaterialDef(data: Uint8Array): MaterialDefData {
  return decodeMaterial(STANDARD_LAYOUT, data);
}

export function encodePBRMaterialDef(material: PBRMaterialDefData): Uint8Array {
  return encodeMaterial(PBR_LAYOUT, material);
}

export function decodePBRMaterialDef(data: Uint8Array): PBRMaterialDefData {
  return decodeMaterial(PBR_LAYOUT, data);
}

/** Read just the hash from a MATERIAL_DEF header. */
export const readHashFromMaterialDef = readLeadingString;

/** Read just the hash from a PBR_MATERIAL_DEF header (same layout as MATERIAL_DEF). */
export const readHashFromPBRMaterialDef = readLeadingString;
