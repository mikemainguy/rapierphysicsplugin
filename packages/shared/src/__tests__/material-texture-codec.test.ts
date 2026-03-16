import { describe, it, expect } from 'vitest';
import {
  OPCODE_MATERIAL_DEF,
  OPCODE_TEXTURE_DEF,
  OPCODE_PBR_MATERIAL_DEF,
  computeTextureHash,
  computeMaterialHash,
  computePBRMaterialHash,
  encodeTextureDef,
  decodeTextureDef,
  readHashFromTextureDef,
  encodeMaterialDef,
  decodeMaterialDef,
  readHashFromMaterialDef,
  encodePBRMaterialDef,
  decodePBRMaterialDef,
  readHashFromPBRMaterialDef,
} from '../index.js';
import type { MaterialDefData, PBRMaterialDefData } from '../index.js';

// --- Test data helpers ---

function makeFakeImage(size: number, seed: number): Uint8Array {
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    data[i] = (i * seed + 37) & 0xff;
  }
  return data;
}

const defaultColors = {
  diffuse: { r: 0.9, g: 0.2, b: 0.2 },
  specular: { r: 0.3, g: 0.3, b: 0.3 },
  emissive: { r: 0, g: 0, b: 0 },
  ambient: { r: 0, g: 0, b: 0 },
};

// --- Texture hash tests ---

describe('computeTextureHash', () => {
  it('should return consistent hash for identical data', () => {
    const img1 = makeFakeImage(256, 1);
    const img2 = makeFakeImage(256, 1);
    expect(computeTextureHash(img1)).toBe(computeTextureHash(img2));
  });

  it('should produce different hashes for different data', () => {
    const img1 = makeFakeImage(256, 1);
    const img2 = makeFakeImage(256, 2);
    expect(computeTextureHash(img1)).not.toBe(computeTextureHash(img2));
  });

  it('should match format "tex-{dataLength}-{hex8}"', () => {
    const img = makeFakeImage(128, 42);
    const hash = computeTextureHash(img);
    const match = hash.match(/^tex-(\d+)-([0-9a-f]{8})$/);
    expect(match).not.toBeNull();
    expect(Number(match![1])).toBe(128);
  });
});

// --- Material hash tests ---

describe('computeMaterialHash', () => {
  it('should return consistent hash for identical properties', () => {
    const hash1 = computeMaterialHash(
      defaultColors.diffuse, defaultColors.specular,
      defaultColors.emissive, defaultColors.ambient,
      1, 64,
    );
    const hash2 = computeMaterialHash(
      defaultColors.diffuse, defaultColors.specular,
      defaultColors.emissive, defaultColors.ambient,
      1, 64,
    );
    expect(hash1).toBe(hash2);
  });

  it('should produce different hashes when colors differ', () => {
    const hash1 = computeMaterialHash(
      { r: 0.9, g: 0.2, b: 0.2 }, defaultColors.specular,
      defaultColors.emissive, defaultColors.ambient,
      1, 64,
    );
    const hash2 = computeMaterialHash(
      { r: 0.2, g: 0.9, b: 0.2 }, defaultColors.specular,
      defaultColors.emissive, defaultColors.ambient,
      1, 64,
    );
    expect(hash1).not.toBe(hash2);
  });

  it('should produce different hashes when alpha differs', () => {
    const hash1 = computeMaterialHash(
      defaultColors.diffuse, defaultColors.specular,
      defaultColors.emissive, defaultColors.ambient,
      1, 64,
    );
    const hash2 = computeMaterialHash(
      defaultColors.diffuse, defaultColors.specular,
      defaultColors.emissive, defaultColors.ambient,
      0.5, 64,
    );
    expect(hash1).not.toBe(hash2);
  });

  it('should produce different hashes when specularPower differs', () => {
    const hash1 = computeMaterialHash(
      defaultColors.diffuse, defaultColors.specular,
      defaultColors.emissive, defaultColors.ambient,
      1, 64,
    );
    const hash2 = computeMaterialHash(
      defaultColors.diffuse, defaultColors.specular,
      defaultColors.emissive, defaultColors.ambient,
      1, 128,
    );
    expect(hash1).not.toBe(hash2);
  });

  it('should produce different hashes when texture hashes differ', () => {
    const hash1 = computeMaterialHash(
      defaultColors.diffuse, defaultColors.specular,
      defaultColors.emissive, defaultColors.ambient,
      1, 64, 'tex-100-aabbccdd',
    );
    const hash2 = computeMaterialHash(
      defaultColors.diffuse, defaultColors.specular,
      defaultColors.emissive, defaultColors.ambient,
      1, 64, 'tex-100-11223344',
    );
    expect(hash1).not.toBe(hash2);
  });

  it('should match format "mat-{hex8}"', () => {
    const hash = computeMaterialHash(
      defaultColors.diffuse, defaultColors.specular,
      defaultColors.emissive, defaultColors.ambient,
      1, 64,
    );
    const match = hash.match(/^mat-([0-9a-f]{8})$/);
    expect(match).not.toBeNull();
  });
});

// --- TEXTURE_DEF encode/decode ---

describe('encodeTextureDef / decodeTextureDef', () => {
  it('should round-trip hash and image data', () => {
    const img = makeFakeImage(512, 7);
    const hash = computeTextureHash(img);
    const encoded = encodeTextureDef(hash, img);
    const decoded = decodeTextureDef(encoded);

    expect(decoded.hash).toBe(hash);
    expect(decoded.imageData).toEqual(img);
  });

  it('should have correct opcode byte', () => {
    const img = makeFakeImage(16, 1);
    const hash = computeTextureHash(img);
    const encoded = encodeTextureDef(hash, img);
    expect(encoded[0]).toBe(OPCODE_TEXTURE_DEF);
    expect(encoded[0]).toBe(0x07);
  });
});

// --- MATERIAL_DEF encode/decode ---

describe('encodeMaterialDef / decodeMaterialDef', () => {
  it('should round-trip without texture hashes', () => {
    const matDef: MaterialDefData = {
      hash: 'mat-aabbccdd',
      diffuseColor: { r: 0.9, g: 0.2, b: 0.2 },
      specularColor: { r: 0.3, g: 0.3, b: 0.3 },
      emissiveColor: { r: 0.1, g: 0.1, b: 0 },
      ambientColor: { r: 0.05, g: 0.05, b: 0.05 },
      alpha: 0.8,
      specularPower: 32,
    };

    const encoded = encodeMaterialDef(matDef);
    const decoded = decodeMaterialDef(encoded);

    expect(decoded.hash).toBe(matDef.hash);
    expect(decoded.diffuseColor.r).toBeCloseTo(matDef.diffuseColor.r, 5);
    expect(decoded.diffuseColor.g).toBeCloseTo(matDef.diffuseColor.g, 5);
    expect(decoded.diffuseColor.b).toBeCloseTo(matDef.diffuseColor.b, 5);
    expect(decoded.specularColor.r).toBeCloseTo(matDef.specularColor.r, 5);
    expect(decoded.specularColor.g).toBeCloseTo(matDef.specularColor.g, 5);
    expect(decoded.specularColor.b).toBeCloseTo(matDef.specularColor.b, 5);
    expect(decoded.emissiveColor.r).toBeCloseTo(matDef.emissiveColor.r, 5);
    expect(decoded.emissiveColor.g).toBeCloseTo(matDef.emissiveColor.g, 5);
    expect(decoded.emissiveColor.b).toBeCloseTo(matDef.emissiveColor.b, 5);
    expect(decoded.ambientColor.r).toBeCloseTo(matDef.ambientColor.r, 5);
    expect(decoded.ambientColor.g).toBeCloseTo(matDef.ambientColor.g, 5);
    expect(decoded.ambientColor.b).toBeCloseTo(matDef.ambientColor.b, 5);
    expect(decoded.alpha).toBeCloseTo(0.8, 5);
    expect(decoded.specularPower).toBeCloseTo(32, 5);
    expect(decoded.diffuseTextureHash).toBeUndefined();
    expect(decoded.normalTextureHash).toBeUndefined();
    expect(decoded.specularTextureHash).toBeUndefined();
    expect(decoded.emissiveTextureHash).toBeUndefined();
  });

  it('should round-trip with all texture hashes', () => {
    const matDef: MaterialDefData = {
      hash: 'mat-11223344',
      diffuseColor: { r: 1, g: 1, b: 1 },
      specularColor: { r: 0.5, g: 0.5, b: 0.5 },
      emissiveColor: { r: 0, g: 0, b: 0 },
      ambientColor: { r: 0, g: 0, b: 0 },
      alpha: 1,
      specularPower: 64,
      diffuseTextureHash: 'tex-1024-aaaaaaaa',
      normalTextureHash: 'tex-2048-bbbbbbbb',
      specularTextureHash: 'tex-512-cccccccc',
      emissiveTextureHash: 'tex-256-dddddddd',
    };

    const encoded = encodeMaterialDef(matDef);
    const decoded = decodeMaterialDef(encoded);

    expect(decoded.hash).toBe(matDef.hash);
    expect(decoded.diffuseTextureHash).toBe('tex-1024-aaaaaaaa');
    expect(decoded.normalTextureHash).toBe('tex-2048-bbbbbbbb');
    expect(decoded.specularTextureHash).toBe('tex-512-cccccccc');
    expect(decoded.emissiveTextureHash).toBe('tex-256-dddddddd');
  });

  it('should round-trip with partial texture hashes', () => {
    const matDef: MaterialDefData = {
      hash: 'mat-55667788',
      diffuseColor: { r: 0.5, g: 0.5, b: 0.5 },
      specularColor: { r: 0.3, g: 0.3, b: 0.3 },
      emissiveColor: { r: 0, g: 0, b: 0 },
      ambientColor: { r: 0, g: 0, b: 0 },
      alpha: 1,
      specularPower: 64,
      diffuseTextureHash: 'tex-1024-aaaaaaaa',
      // no normal, specular, or emissive texture
    };

    const encoded = encodeMaterialDef(matDef);
    const decoded = decodeMaterialDef(encoded);

    expect(decoded.diffuseTextureHash).toBe('tex-1024-aaaaaaaa');
    expect(decoded.normalTextureHash).toBeUndefined();
    expect(decoded.specularTextureHash).toBeUndefined();
    expect(decoded.emissiveTextureHash).toBeUndefined();
  });

  it('should have correct opcode byte', () => {
    const matDef: MaterialDefData = {
      hash: 'mat-00000000',
      diffuseColor: { r: 0, g: 0, b: 0 },
      specularColor: { r: 0, g: 0, b: 0 },
      emissiveColor: { r: 0, g: 0, b: 0 },
      ambientColor: { r: 0, g: 0, b: 0 },
      alpha: 1,
      specularPower: 64,
    };
    const encoded = encodeMaterialDef(matDef);
    expect(encoded[0]).toBe(OPCODE_MATERIAL_DEF);
    expect(encoded[0]).toBe(0x06);
  });
});

// --- Fast header readers ---

describe('readHashFromTextureDef', () => {
  it('should read hash without full decode', () => {
    const img = makeFakeImage(100, 3);
    const hash = computeTextureHash(img);
    const encoded = encodeTextureDef(hash, img);

    const fastHash = readHashFromTextureDef(encoded);
    expect(fastHash).toBe(hash);
  });
});

describe('readHashFromMaterialDef', () => {
  it('should read hash without full decode', () => {
    const matDef: MaterialDefData = {
      hash: 'mat-aabbccdd',
      diffuseColor: { r: 0.5, g: 0.5, b: 0.5 },
      specularColor: { r: 0.3, g: 0.3, b: 0.3 },
      emissiveColor: { r: 0, g: 0, b: 0 },
      ambientColor: { r: 0, g: 0, b: 0 },
      alpha: 1,
      specularPower: 64,
    };
    const encoded = encodeMaterialDef(matDef);

    const fastHash = readHashFromMaterialDef(encoded);
    expect(fastHash).toBe('mat-aabbccdd');
  });
});

// --- PBR Material hash tests ---

const defaultPBRColors = {
  albedo: { r: 0.8, g: 0.2, b: 0.2 },
  reflectivity: { r: 1, g: 1, b: 1 },
  emissive: { r: 0, g: 0, b: 0 },
  ambient: { r: 0, g: 0, b: 0 },
};

describe('computePBRMaterialHash', () => {
  it('should return consistent hash for identical properties', () => {
    const hash1 = computePBRMaterialHash(
      defaultPBRColors.albedo, defaultPBRColors.reflectivity,
      defaultPBRColors.emissive, defaultPBRColors.ambient,
      1, 0.5, 0.5, 0.9, 1.5, 1, 1, 1,
    );
    const hash2 = computePBRMaterialHash(
      defaultPBRColors.albedo, defaultPBRColors.reflectivity,
      defaultPBRColors.emissive, defaultPBRColors.ambient,
      1, 0.5, 0.5, 0.9, 1.5, 1, 1, 1,
    );
    expect(hash1).toBe(hash2);
  });

  it('should produce different hashes when colors differ', () => {
    const hash1 = computePBRMaterialHash(
      { r: 0.8, g: 0.2, b: 0.2 }, defaultPBRColors.reflectivity,
      defaultPBRColors.emissive, defaultPBRColors.ambient,
      1, 0.5, 0.5, 0.9, 1.5, 1, 1, 1,
    );
    const hash2 = computePBRMaterialHash(
      { r: 0.2, g: 0.8, b: 0.2 }, defaultPBRColors.reflectivity,
      defaultPBRColors.emissive, defaultPBRColors.ambient,
      1, 0.5, 0.5, 0.9, 1.5, 1, 1, 1,
    );
    expect(hash1).not.toBe(hash2);
  });

  it('should match format "pbr-{hex8}"', () => {
    const hash = computePBRMaterialHash(
      defaultPBRColors.albedo, defaultPBRColors.reflectivity,
      defaultPBRColors.emissive, defaultPBRColors.ambient,
      1, 0.5, 0.5, 0.9, 1.5, 1, 1, 1,
    );
    const match = hash.match(/^pbr-([0-9a-f]{8})$/);
    expect(match).not.toBeNull();
  });

  it('should handle null metallic and roughness', () => {
    const hash1 = computePBRMaterialHash(
      defaultPBRColors.albedo, defaultPBRColors.reflectivity,
      defaultPBRColors.emissive, defaultPBRColors.ambient,
      1, null, null, 0.9, 1.5, 1, 1, 1,
    );
    const hash2 = computePBRMaterialHash(
      defaultPBRColors.albedo, defaultPBRColors.reflectivity,
      defaultPBRColors.emissive, defaultPBRColors.ambient,
      1, null, null, 0.9, 1.5, 1, 1, 1,
    );
    expect(hash1).toBe(hash2);
  });

  it('should produce different hashes for null vs 0 metallic', () => {
    const hash1 = computePBRMaterialHash(
      defaultPBRColors.albedo, defaultPBRColors.reflectivity,
      defaultPBRColors.emissive, defaultPBRColors.ambient,
      1, null, 0.5, 0.9, 1.5, 1, 1, 1,
    );
    const hash2 = computePBRMaterialHash(
      defaultPBRColors.albedo, defaultPBRColors.reflectivity,
      defaultPBRColors.emissive, defaultPBRColors.ambient,
      1, 0, 0.5, 0.9, 1.5, 1, 1, 1,
    );
    expect(hash1).not.toBe(hash2);
  });
});

// --- PBR_MATERIAL_DEF encode/decode ---

describe('encodePBRMaterialDef / decodePBRMaterialDef', () => {
  it('should round-trip without textures', () => {
    const matDef: PBRMaterialDefData = {
      hash: 'pbr-aabbccdd',
      albedoColor: { r: 0.9, g: 0.2, b: 0.2 },
      reflectivityColor: { r: 1, g: 1, b: 1 },
      emissiveColor: { r: 0.1, g: 0.1, b: 0 },
      ambientColor: { r: 0.05, g: 0.05, b: 0.05 },
      alpha: 0.8,
      metallic: 0.5,
      roughness: 0.3,
      microSurface: 0.9,
      indexOfRefraction: 1.5,
      directIntensity: 1,
      environmentIntensity: 1,
      specularIntensity: 1,
    };

    const encoded = encodePBRMaterialDef(matDef);
    const decoded = decodePBRMaterialDef(encoded);

    expect(decoded.hash).toBe(matDef.hash);
    expect(decoded.albedoColor.r).toBeCloseTo(0.9, 5);
    expect(decoded.albedoColor.g).toBeCloseTo(0.2, 5);
    expect(decoded.albedoColor.b).toBeCloseTo(0.2, 5);
    expect(decoded.reflectivityColor.r).toBeCloseTo(1, 5);
    expect(decoded.emissiveColor.r).toBeCloseTo(0.1, 5);
    expect(decoded.ambientColor.r).toBeCloseTo(0.05, 5);
    expect(decoded.alpha).toBeCloseTo(0.8, 5);
    expect(decoded.metallic).toBeCloseTo(0.5, 5);
    expect(decoded.roughness).toBeCloseTo(0.3, 5);
    expect(decoded.microSurface).toBeCloseTo(0.9, 5);
    expect(decoded.indexOfRefraction).toBeCloseTo(1.5, 5);
    expect(decoded.directIntensity).toBeCloseTo(1, 5);
    expect(decoded.environmentIntensity).toBeCloseTo(1, 5);
    expect(decoded.specularIntensity).toBeCloseTo(1, 5);
    expect(decoded.albedoTextureHash).toBeUndefined();
    expect(decoded.bumpTextureHash).toBeUndefined();
    expect(decoded.metallicTextureHash).toBeUndefined();
    expect(decoded.reflectivityTextureHash).toBeUndefined();
    expect(decoded.emissiveTextureHash).toBeUndefined();
    expect(decoded.ambientTextureHash).toBeUndefined();
    expect(decoded.opacityTextureHash).toBeUndefined();
  });

  it('should round-trip with all 7 textures', () => {
    const matDef: PBRMaterialDefData = {
      hash: 'pbr-11223344',
      albedoColor: { r: 1, g: 1, b: 1 },
      reflectivityColor: { r: 0.5, g: 0.5, b: 0.5 },
      emissiveColor: { r: 0, g: 0, b: 0 },
      ambientColor: { r: 0, g: 0, b: 0 },
      alpha: 1,
      metallic: 1,
      roughness: 0,
      microSurface: 1,
      indexOfRefraction: 1.5,
      directIntensity: 1,
      environmentIntensity: 1,
      specularIntensity: 1,
      albedoTextureHash: 'tex-1024-aaaaaaaa',
      bumpTextureHash: 'tex-2048-bbbbbbbb',
      metallicTextureHash: 'tex-512-cccccccc',
      reflectivityTextureHash: 'tex-256-dddddddd',
      emissiveTextureHash: 'tex-128-eeeeeeee',
      ambientTextureHash: 'tex-64-ffffffff',
      opacityTextureHash: 'tex-32-11111111',
    };

    const encoded = encodePBRMaterialDef(matDef);
    const decoded = decodePBRMaterialDef(encoded);

    expect(decoded.hash).toBe(matDef.hash);
    expect(decoded.albedoTextureHash).toBe('tex-1024-aaaaaaaa');
    expect(decoded.bumpTextureHash).toBe('tex-2048-bbbbbbbb');
    expect(decoded.metallicTextureHash).toBe('tex-512-cccccccc');
    expect(decoded.reflectivityTextureHash).toBe('tex-256-dddddddd');
    expect(decoded.emissiveTextureHash).toBe('tex-128-eeeeeeee');
    expect(decoded.ambientTextureHash).toBe('tex-64-ffffffff');
    expect(decoded.opacityTextureHash).toBe('tex-32-11111111');
  });

  it('should round-trip with partial textures', () => {
    const matDef: PBRMaterialDefData = {
      hash: 'pbr-55667788',
      albedoColor: { r: 0.5, g: 0.5, b: 0.5 },
      reflectivityColor: { r: 0.3, g: 0.3, b: 0.3 },
      emissiveColor: { r: 0, g: 0, b: 0 },
      ambientColor: { r: 0, g: 0, b: 0 },
      alpha: 1,
      metallic: 0.8,
      roughness: 0.2,
      microSurface: 0.9,
      indexOfRefraction: 1.5,
      directIntensity: 1,
      environmentIntensity: 1,
      specularIntensity: 1,
      albedoTextureHash: 'tex-1024-aaaaaaaa',
      metallicTextureHash: 'tex-512-cccccccc',
    };

    const encoded = encodePBRMaterialDef(matDef);
    const decoded = decodePBRMaterialDef(encoded);

    expect(decoded.albedoTextureHash).toBe('tex-1024-aaaaaaaa');
    expect(decoded.bumpTextureHash).toBeUndefined();
    expect(decoded.metallicTextureHash).toBe('tex-512-cccccccc');
    expect(decoded.reflectivityTextureHash).toBeUndefined();
    expect(decoded.emissiveTextureHash).toBeUndefined();
    expect(decoded.ambientTextureHash).toBeUndefined();
    expect(decoded.opacityTextureHash).toBeUndefined();
  });

  it('should handle null metallic and roughness via NaN sentinel', () => {
    const matDef: PBRMaterialDefData = {
      hash: 'pbr-nulltest1',
      albedoColor: { r: 1, g: 1, b: 1 },
      reflectivityColor: { r: 1, g: 1, b: 1 },
      emissiveColor: { r: 0, g: 0, b: 0 },
      ambientColor: { r: 0, g: 0, b: 0 },
      alpha: 1,
      metallic: null,
      roughness: null,
      microSurface: 0.9,
      indexOfRefraction: 1.5,
      directIntensity: 1,
      environmentIntensity: 1,
      specularIntensity: 1,
    };

    const encoded = encodePBRMaterialDef(matDef);
    const decoded = decodePBRMaterialDef(encoded);

    expect(decoded.metallic).toBeNull();
    expect(decoded.roughness).toBeNull();
  });

  it('should have correct opcode byte', () => {
    const matDef: PBRMaterialDefData = {
      hash: 'pbr-00000000',
      albedoColor: { r: 0, g: 0, b: 0 },
      reflectivityColor: { r: 0, g: 0, b: 0 },
      emissiveColor: { r: 0, g: 0, b: 0 },
      ambientColor: { r: 0, g: 0, b: 0 },
      alpha: 1,
      metallic: 0,
      roughness: 0,
      microSurface: 0,
      indexOfRefraction: 1,
      directIntensity: 1,
      environmentIntensity: 1,
      specularIntensity: 1,
    };
    const encoded = encodePBRMaterialDef(matDef);
    expect(encoded[0]).toBe(OPCODE_PBR_MATERIAL_DEF);
    expect(encoded[0]).toBe(0x08);
  });
});

// --- PBR Fast header reader ---

describe('readHashFromPBRMaterialDef', () => {
  it('should read hash without full decode', () => {
    const matDef: PBRMaterialDefData = {
      hash: 'pbr-aabbccdd',
      albedoColor: { r: 0.5, g: 0.5, b: 0.5 },
      reflectivityColor: { r: 0.3, g: 0.3, b: 0.3 },
      emissiveColor: { r: 0, g: 0, b: 0 },
      ambientColor: { r: 0, g: 0, b: 0 },
      alpha: 1,
      metallic: 0.5,
      roughness: 0.5,
      microSurface: 0.9,
      indexOfRefraction: 1.5,
      directIntensity: 1,
      environmentIntensity: 1,
      specularIntensity: 1,
    };
    const encoded = encodePBRMaterialDef(matDef);

    const fastHash = readHashFromPBRMaterialDef(encoded);
    expect(fastHash).toBe('pbr-aabbccdd');
  });
});
