import {
  OPCODE_MESH_BINARY,
  OPCODE_GEOMETRY_DEF,
  OPCODE_MESH_REF,
  OPCODE_MATERIAL_DEF,
  OPCODE_PBR_MATERIAL_DEF,
  OPCODE_TEXTURE_DEF,
  readBodyIdFromMeshBinary,
  readBodyIdFromMeshRef,
  readHashFromGeometryDef,
  readHashFromMaterialDef,
  readHashFromTextureDef,
} from '@rapierphysicsplugin/shared';

type Store = Map<string, Uint8Array>;

const ASSET_OPCODES: ReadonlySet<number> = new Set([
  OPCODE_MESH_BINARY, OPCODE_GEOMETRY_DEF, OPCODE_MESH_REF, OPCODE_MATERIAL_DEF, OPCODE_PBR_MATERIAL_DEF, OPCODE_TEXTURE_DEF,
]);

/** Whether a message's first byte marks it as a binary asset message. */
export function isAssetOpcode(opcode: number | undefined): boolean {
  return opcode !== undefined && ASSET_OPCODES.has(opcode);
}

/**
 * The binary asset messages a room has relayed (whole meshes, geometry,
 * materials, textures, mesh references), kept for clients that join later.
 * Nothing is decoded: each message is filed under the id or hash in its header.
 */
export class AssetStore {
  // By body id: the latest message for a body replaces the one before.
  private readonly wholeMeshes: Store = new Map();
  private readonly meshRefs: Store = new Map();
  // By content hash: the first message is kept, and stays when its bodies go, for reuse.
  private readonly textures: Store = new Map();
  private readonly materials: Store = new Map(); // standard and PBR; their hashes differ by prefix
  private readonly geometries: Store = new Map();

  /** Keeps a copy of an asset message. Returns false, keeping nothing, for any other message. */
  add(data: Uint8Array): boolean {
    switch (data[0]) {
      case OPCODE_MESH_BINARY: this.wholeMeshes.set(readBodyIdFromMeshBinary(data), new Uint8Array(data)); return true;
      case OPCODE_MESH_REF: this.meshRefs.set(readBodyIdFromMeshRef(data), new Uint8Array(data)); return true;
      case OPCODE_TEXTURE_DEF: return keepFirst(this.textures, readHashFromTextureDef(data), data);
      case OPCODE_MATERIAL_DEF:
      case OPCODE_PBR_MATERIAL_DEF: return keepFirst(this.materials, readHashFromMaterialDef(data), data);
      case OPCODE_GEOMETRY_DEF: return keepFirst(this.geometries, readHashFromGeometryDef(data), data);
      default: return false;
    }
  }

  /** Forgets what belongs to one body. Geometry, materials and textures stay. */
  removeBody(bodyId: string): void {
    this.wholeMeshes.delete(bodyId);
    this.meshRefs.delete(bodyId);
  }

  /** Every stored message, ordered so each arrives after what it names: a mesh reference after its geometry and material, a material after its textures. */
  *all(): IterableIterator<Uint8Array> {
    for (const store of [this.wholeMeshes, this.textures, this.materials, this.geometries, this.meshRefs]) yield* store.values();
  }

  clear(): void {
    for (const store of [this.wholeMeshes, this.textures, this.materials, this.geometries, this.meshRefs]) store.clear();
  }
}

function keepFirst(store: Store, key: string, data: Uint8Array): true {
  if (!store.has(key)) store.set(key, new Uint8Array(data));
  return true;
}
