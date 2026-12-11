import { describe, it, expect } from 'vitest';
import { encodeMeshBinary, encodeMeshRef, encodeGeometryDef, encodeTextureDef, encodeMessage, MessageType } from '@rapierphysicsplugin/shared';
import { AssetStore, isAssetOpcode } from '../asset-store.js';

const tri = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
const idx = new Uint32Array([0, 1, 2]);

describe('AssetStore', () => {
  it('keeps its own copy: the caller may reuse the buffer it passed in', () => {
    const store = new AssetStore();
    const messages = [encodeMeshBinary('m1', tri, undefined, undefined, undefined, idx), encodeTextureDef('tex-1', new Uint8Array([1, 2, 3])),
      encodeGeometryDef('geo-1', tri, undefined, undefined, undefined, idx), encodeMeshRef('b1', 'geo-1', 'mat-1')];
    const originals = messages.map((m) => Array.from(m));
    for (const m of messages) expect(store.add(m)).toBe(true);
    for (const m of messages) m.fill(0xEE);
    expect([...store.all()].map((m) => Array.from(m))).toEqual(originals);
  });

  it('refuses anything that is not an asset message, and keeps nothing', () => {
    const store = new AssetStore();
    for (const data of [new Uint8Array(0), new Uint8Array([0x01, 1, 2]), new Uint8Array([0x02, 1, 2]), new Uint8Array([0x09]),
      encodeMessage({ type: MessageType.START_SIMULATION })]) {
      expect(store.add(data)).toBe(false);
      expect(isAssetOpcode(data[0])).toBe(false);
    }
    expect([...store.all()]).toEqual([]);
    for (const opcode of [0x03, 0x04, 0x05, 0x06, 0x07, 0x08]) expect(isAssetOpcode(opcode)).toBe(true);
  });
});
