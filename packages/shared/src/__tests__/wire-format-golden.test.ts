/**
 * The exact bytes of the asset messages (geometry, mesh references, textures,
 * materials, the old whole-mesh message) and the content hashes that name
 * them. Clients and servers of different versions share these, and hashes are
 * how identical assets are recognised, so neither may change by accident.
 *
 * The snapshots were recorded from the hand-written codecs of 1.0.22. If one
 * changes, the wire format changed: that needs a new opcode, not a new snapshot.
 */
import { describe, it, expect } from 'vitest';
import {
  encodeGeometryDef, decodeGeometryDef, computeGeometryHash, encodeMeshRef, decodeMeshRef,
  encodeMeshBinary, decodeMeshBinary,
  encodeTextureDef, decodeTextureDef, computeTextureHash,
  encodeMaterialDef, decodeMaterialDef, computeMaterialHash,
  encodePBRMaterialDef, decodePBRMaterialDef, computePBRMaterialHash,
  encodeRoomState, decodeRoomState, assertIdLength, MessageType, MAX_ID_BYTES,
} from '../index.js';
import type { MaterialDefData, PBRMaterialDefData } from '../index.js';

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const rgb = (r: number, g: number, b: number) => ({ r, g, b });

// A unit quad. Values are exact in 32-bit floats, so decoding gives them back exactly.
const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
const colors = new Float32Array([1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1, 0.5, 0.5, 0.5, 1]);
const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);

const standard: MaterialDefData = {
  hash: 'mat-0badf00d',
  diffuseColor: rgb(1, 0.5, 0.25), specularColor: rgb(0.125, 0.25, 0.5), emissiveColor: rgb(0, 0, 0), ambientColor: rgb(0.75, 0.75, 0.75),
  alpha: 0.5, specularPower: 64,
};
const standardTextures = { diffuseTextureHash: 'tex-5-aaaaaaaa', normalTextureHash: 'tex-6-bbbbbbbb', specularTextureHash: 'tex-7-cccccccc', emissiveTextureHash: 'tex-8-dddddddd' };
const pbr: PBRMaterialDefData = {
  hash: 'pbr-0badf00d',
  albedoColor: rgb(1, 0.5, 0.25), reflectivityColor: rgb(0.125, 0.25, 0.5), emissiveColor: rgb(0, 0, 0), ambientColor: rgb(0.75, 0.75, 0.75),
  alpha: 1, metallic: 0.25, roughness: 0.75, microSurface: 0.5, indexOfRefraction: 1.5, directIntensity: 1, environmentIntensity: 2, specularIntensity: 0.5,
};
const pbrTextures = {
  albedoTextureHash: 'tex-1-a', bumpTextureHash: 'tex-2-b', metallicTextureHash: 'tex-3-c', reflectivityTextureHash: 'tex-4-d',
  emissiveTextureHash: 'tex-5-e', ambientTextureHash: 'tex-6-f', opacityTextureHash: 'tex-7-g',
};
const standardHash = (m: MaterialDefData) => computeMaterialHash(
  m.diffuseColor, m.specularColor, m.emissiveColor, m.ambientColor, m.alpha, m.specularPower,
  m.diffuseTextureHash, m.normalTextureHash, m.specularTextureHash, m.emissiveTextureHash,
);
const pbrHash = (m: PBRMaterialDefData) => computePBRMaterialHash(
  m.albedoColor, m.reflectivityColor, m.emissiveColor, m.ambientColor, m.alpha, m.metallic, m.roughness, m.microSurface,
  m.indexOfRefraction, m.directIntensity, m.environmentIntensity, m.specularIntensity,
  m.albedoTextureHash, m.bumpTextureHash, m.metallicTextureHash, m.reflectivityTextureHash, m.emissiveTextureHash, m.ambientTextureHash, m.opacityTextureHash,
);

describe('asset wire format: exact bytes', () => {
  it('GEOMETRY_DEF', () => {
    expect(hex(encodeGeometryDef('4-6-0badf00d', positions, undefined, undefined, undefined, indices))).toMatchInlineSnapshot(`"040c342d362d30626164663030640004000000060000000000000000000000000000000000803f00000000000000000000803f0000803f00000000000000000000803f00000000000000000100000002000000000000000200000003000000"`);
    expect(hex(encodeGeometryDef('4-6-0badf00d', positions, normals, uvs, colors, indices))).toMatchInlineSnapshot(`"040c342d362d30626164663030640704000000060000000000000000000000000000000000803f00000000000000000000803f0000803f00000000000000000000803f0000000000000000000000000000803f00000000000000000000803f00000000000000000000803f00000000000000000000803f00000000000000000000803f000000000000803f0000803f000000000000803f0000803f00000000000000000000803f000000000000803f000000000000803f00000000000000000000803f0000803f0000003f0000003f0000003f0000803f000000000100000002000000000000000200000003000000"`);
    expect(hex(encodeGeometryDef('4-6-0badf00d', positions, undefined, uvs, undefined, indices))).toMatchInlineSnapshot(`"040c342d362d30626164663030640204000000060000000000000000000000000000000000803f00000000000000000000803f0000803f00000000000000000000803f0000000000000000000000000000803f000000000000803f0000803f000000000000803f000000000100000002000000000000000200000003000000"`);
  });

  it('MESH_REF', () => {
    expect(hex(encodeMeshRef('crate_17', '4-6-0badf00d', 'mat-0badf00d'))).toMatchInlineSnapshot(`"050863726174655f31370c342d362d30626164663030640c6d61742d3062616466303064"`);
    expect(hex(encodeMeshRef('é', '', ''))).toMatchInlineSnapshot(`"0502c3a90000"`);
  });

  it('MESH_BINARY (the old whole-mesh message)', () => {
    expect(hex(encodeMeshBinary('crate_17', positions, normals, uvs, colors, indices, rgb(1, 0.5, 0.25), rgb(0.125, 0.25, 0.5)))).toMatchInlineSnapshot(`"030863726174655f31370704000000060000000000000000000000000000000000803f00000000000000000000803f0000803f00000000000000000000803f0000000000000000000000000000803f00000000000000000000803f00000000000000000000803f00000000000000000000803f00000000000000000000803f000000000000803f0000803f000000000000803f0000803f00000000000000000000803f000000000000803f000000000000803f00000000000000000000803f0000803f0000003f0000003f0000003f0000803f0000000001000000020000000000000002000000030000000000803f0000003f0000803e0000003e0000803e0000003f"`);
    expect(hex(encodeMeshBinary('b', positions, undefined, undefined, undefined, indices))).toMatchInlineSnapshot(`"0301620004000000060000000000000000000000000000000000803f00000000000000000000803f0000803f00000000000000000000803f000000000000000001000000020000000000000002000000030000000000003f0000003f0000003f9a99993e9a99993e9a99993e"`);
  });

  it('TEXTURE_DEF', () => {
    expect(hex(encodeTextureDef('tex-5-0badf00d', new Uint8Array([1, 2, 3, 254, 255])))).toMatchInlineSnapshot(`"070e7465782d352d306261646630306405000000010203feff"`);
    expect(hex(encodeTextureDef('t', new Uint8Array(0)))).toMatchInlineSnapshot(`"07017400000000"`);
  });

  it('MATERIAL_DEF', () => {
    expect(hex(encodeMaterialDef(standard))).toMatchInlineSnapshot(`"060c6d61742d30626164663030640000803f0000003f0000803e0000003e0000803e0000003f0000000000000000000000000000403f0000403f0000403f0000003f0000804200"`);
    expect(hex(encodeMaterialDef({ ...standard, ...standardTextures }))).toMatchInlineSnapshot(`"060c6d61742d30626164663030640000803f0000003f0000803e0000003e0000803e0000003f0000000000000000000000000000403f0000403f0000403f0000003f000080420f0e7465782d352d61616161616161610e7465782d362d62626262626262620e7465782d372d63636363636363630e7465782d382d6464646464646464"`);
    expect(hex(encodeMaterialDef({ ...standard, normalTextureHash: 'tex-6-bbbbbbbb', emissiveTextureHash: 'tex-8-dddddddd' }))).toMatchInlineSnapshot(`"060c6d61742d30626164663030640000803f0000003f0000803e0000003e0000803e0000003f0000000000000000000000000000403f0000403f0000403f0000003f000080420a0e7465782d362d62626262626262620e7465782d382d6464646464646464"`);
  });

  it('PBR_MATERIAL_DEF', () => {
    expect(hex(encodePBRMaterialDef(pbr))).toMatchInlineSnapshot(`"080c7062722d30626164663030640000803f0000003f0000803e0000003e0000803e0000003f0000000000000000000000000000403f0000403f0000403f0000803f0000803e0000403f0000003f0000c03f0000803f000000400000003f00"`);
    expect(hex(encodePBRMaterialDef({ ...pbr, metallic: null, roughness: null }))).toMatchInlineSnapshot(`"080c7062722d30626164663030640000803f0000003f0000803e0000003e0000803e0000003f0000000000000000000000000000403f0000403f0000403f0000803f0000c07f0000c07f0000003f0000c03f0000803f000000400000003f00"`);
    expect(hex(encodePBRMaterialDef({ ...pbr, ...pbrTextures }))).toMatchInlineSnapshot(`"080c7062722d30626164663030640000803f0000003f0000803e0000003e0000803e0000003f0000000000000000000000000000403f0000403f0000403f0000803f0000803e0000403f0000003f0000c03f0000803f000000400000003f7f077465782d312d61077465782d322d62077465782d332d63077465782d342d64077465782d352d65077465782d362d66077465782d372d67"`);
    expect(hex(encodePBRMaterialDef({ ...pbr, bumpTextureHash: 'tex-2-b', opacityTextureHash: 'tex-7-g' }))).toMatchInlineSnapshot(`"080c7062722d30626164663030640000803f0000003f0000803e0000003e0000803e0000003f0000000000000000000000000000403f0000403f0000403f0000803f0000803e0000403f0000003f0000c03f0000803f000000400000003f42077465782d322d62077465782d372d67"`);
  });
});

describe('content hashes', () => {
  it('geometry, texture, material and PBR material hashes', () => {
    expect([
      computeGeometryHash(positions, undefined, undefined, undefined, indices),
      computeGeometryHash(positions, normals, uvs, colors, indices),
      computeGeometryHash(positions, undefined, uvs, undefined, indices),
      computeTextureHash(new Uint8Array([1, 2, 3, 254, 255])),
      computeTextureHash(new Uint8Array(0)),
      standardHash(standard),
      standardHash({ ...standard, ...standardTextures }),
      standardHash({ ...standard, normalTextureHash: 'tex-6-bbbbbbbb' }),
      pbrHash(pbr),
      pbrHash({ ...pbr, metallic: null, roughness: null }),
      pbrHash({ ...pbr, ...pbrTextures }),
      pbrHash({ ...pbr, opacityTextureHash: 'tex-7-g' }),
    ]).toMatchInlineSnapshot(`
      [
        "4-6-7e34d5a7",
        "4-6-e9f0f8c7",
        "4-6-7bb9c5e7",
        "tex-5-c9053990",
        "tex-0-811c9dc5",
        "mat-e4b99e7c",
        "mat-2b08d69c",
        "mat-16b0e5fd",
        "pbr-0332b855",
        "pbr-2a3999e2",
        "pbr-7aa5df14",
        "pbr-e0508e26",
      ]
    `);
  });

  it('a view into a larger buffer hashes like a copy of it', () => {
    const padded = new Float32Array(positions.length + 2);
    padded.set(positions, 1);
    expect(computeGeometryHash(padded.subarray(1, 1 + positions.length), undefined, undefined, undefined, indices))
      .toBe(computeGeometryHash(positions, undefined, undefined, undefined, indices));
  });
});

describe('asset wire format: decoding', () => {
  /** The message as it arrives: somewhere inside a larger buffer, at an odd offset. */
  const received = (bytes: Uint8Array) => {
    const frame = new Uint8Array(bytes.length + 7);
    frame.set(bytes, 3);
    return frame.subarray(3, 3 + bytes.length);
  };

  it('every message decodes to what was encoded, also from an unaligned view', () => {
    for (const wrap of [(b: Uint8Array) => b, received]) {
      expect(decodeGeometryDef(wrap(encodeGeometryDef('4-6-0badf00d', positions, normals, uvs, colors, indices))))
        .toEqual({ hash: '4-6-0badf00d', positions, normals, uvs, colors, indices });
      expect(decodeGeometryDef(wrap(encodeGeometryDef('h', positions, undefined, uvs, undefined, indices))))
        .toEqual({ hash: 'h', positions, normals: undefined, uvs, colors: undefined, indices });
      expect(decodeMeshRef(wrap(encodeMeshRef('crate_17', '4-6-0badf00d', 'mat-0badf00d'))))
        .toEqual({ bodyId: 'crate_17', geometryHash: '4-6-0badf00d', materialHash: 'mat-0badf00d' });
      expect(decodeMeshBinary(wrap(encodeMeshBinary('crate_17', positions, normals, uvs, colors, indices, rgb(1, 0.5, 0.25), rgb(0.125, 0.25, 0.5)))))
        .toEqual({ bodyId: 'crate_17', positions, normals, uvs, colors, indices, diffuseColor: rgb(1, 0.5, 0.25), specularColor: rgb(0.125, 0.25, 0.5) });
      expect(decodeTextureDef(wrap(encodeTextureDef('tex-5-0badf00d', new Uint8Array([1, 2, 3, 254, 255])))))
        .toEqual({ hash: 'tex-5-0badf00d', imageData: new Uint8Array([1, 2, 3, 254, 255]) });
      expect(decodeMaterialDef(wrap(encodeMaterialDef(standard)))).toEqual(standard);
      expect(decodeMaterialDef(wrap(encodeMaterialDef({ ...standard, ...standardTextures })))).toEqual({ ...standard, ...standardTextures });
      expect(decodePBRMaterialDef(wrap(encodePBRMaterialDef({ ...pbr, ...pbrTextures })))).toEqual({ ...pbr, ...pbrTextures });
      expect(decodePBRMaterialDef(wrap(encodePBRMaterialDef({ ...pbr, metallic: null, roughness: null })))).toEqual({ ...pbr, metallic: null, roughness: null });
    }
  });

  it('decoded arrays are copies: they outlive the network buffer and are usable as typed arrays', () => {
    const bytes = received(encodeGeometryDef('h', positions, normals, uvs, colors, indices));
    const decoded = decodeGeometryDef(bytes);
    bytes.fill(0);
    expect(decoded.positions).toEqual(positions);
    expect(decoded.indices).toEqual(indices);
    expect(decoded.positions.byteOffset % 4).toBe(0);
  });

  it('the old whole-mesh message defaults its colours', () => {
    const decoded = decodeMeshBinary(encodeMeshBinary('b', positions, undefined, undefined, undefined, indices));
    expect(decoded.diffuseColor).toEqual(rgb(0.5, 0.5, 0.5));
    expect(decoded.specularColor!.r).toBeCloseTo(0.3, 6);
    expect(decoded.normals).toBeUndefined();
  });

  it('encoders allocate exactly the message, with no spare bytes or second copy', () => {
    for (const bytes of [
      encodeGeometryDef('4-6-0badf00d', positions, normals, uvs, colors, indices),
      encodeMeshBinary('crate_17', positions, normals, uvs, colors, indices),
      encodeTextureDef('tex-5-0badf00d', new Uint8Array(5000)),
    ]) {
      expect(bytes.byteOffset).toBe(0);
      expect(bytes.buffer.byteLength).toBe(bytes.length);
    }
  });
});

describe('ids and hashes longer than 255 bytes', () => {
  // A string's length travels in one byte. Before 1.0.23 a longer one wrapped that byte and corrupted the message.
  const fits = 'x'.repeat(255);
  const tooLong = 'x'.repeat(256);
  const wide = '日'.repeat(86); // 86 characters, 258 bytes
  const state = (id: string) => ({
    type: MessageType.ROOM_STATE as const, tick: 1, timestamp: 2, isDelta: false,
    bodies: [{ id, position: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, linVel: { x: 0, y: 0, z: 0 }, angVel: { x: 0, y: 0, z: 0 } }],
  });

  it('every asset message refuses one, naming the limit and the size', () => {
    const material = { ...standard, hash: 'h' };
    const attempts = [
      () => encodeMeshRef(tooLong, 'g', 'm'),
      () => encodeMeshRef('b', tooLong, 'm'),
      () => encodeMeshRef('b', 'g', tooLong),
      () => encodeMeshRef(wide, 'g', 'm'),
      () => encodeGeometryDef(tooLong, positions, undefined, undefined, undefined, indices),
      () => encodeMeshBinary(tooLong, positions, undefined, undefined, undefined, indices),
      () => encodeTextureDef(tooLong, new Uint8Array(1)),
      () => encodeMaterialDef({ ...material, hash: tooLong }),
      () => encodeMaterialDef({ ...material, normalTextureHash: tooLong }),
      () => encodePBRMaterialDef({ ...pbr, opacityTextureHash: tooLong }),
    ];
    for (const attempt of attempts) expect(attempt).toThrow(RangeError);
    expect(() => encodeMeshRef(tooLong, 'g', 'm')).toThrow(/256 bytes.*limit is 255 bytes/);
    expect(() => encodeMeshRef(wide, 'g', 'm')).toThrow(/258 bytes/);
  });

  it('255 bytes still travels whole', () => {
    expect(decodeMeshRef(encodeMeshRef(fits, fits, fits))).toEqual({ bodyId: fits, geometryHash: fits, materialHash: fits });
    expect(decodeGeometryDef(encodeGeometryDef(fits, positions, undefined, undefined, undefined, indices)).hash).toBe(fits);
    expect(decodeMaterialDef(encodeMaterialDef({ ...standard, diffuseTextureHash: fits })).diffuseTextureHash).toBe(fits);
  });

  it('room state with string ids refuses one; with numeric ids the string never travels', () => {
    expect(() => encodeRoomState(state(tooLong))).toThrow(/Body id is 256 bytes/);
    expect(decodeRoomState(encodeRoomState(state(fits))).bodies[0].id).toBe(fits);
    const bytes = encodeRoomState(state(tooLong), new Map([[tooLong, 7]]));
    expect(decodeRoomState(bytes, new Map([[7, tooLong]])).bodies[0].id).toBe(tooLong);
  });

  it('assertIdLength counts UTF-8 bytes, not characters', () => {
    expect(MAX_ID_BYTES).toBe(255);
    expect(() => assertIdLength(fits)).not.toThrow();
    expect(() => assertIdLength('日'.repeat(85))).not.toThrow(); // 255 bytes
    expect(() => assertIdLength(wide, 'Body id')).toThrow(/^Body id is 258 bytes as UTF-8 \("日+…"\); the limit is 255 bytes$/);
    expect(() => assertIdLength(tooLong)).toThrow(RangeError);
  });
});
