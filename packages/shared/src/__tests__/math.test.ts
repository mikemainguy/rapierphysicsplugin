import { describe, it, expect } from 'vitest';
import { Quaternion, Vector3, Matrix } from '@babylonjs/core';
import { rotate, rotateInverse, multiplyQuat, normalizeQuat, lerpVec3, slerpQuat, quatFromBasis } from '../math.js';
import type { Quat, Vec3 } from '../types.js';

/** Expected values come from Babylon's own Quaternion, Vector3 and Matrix. */
const bq = (q: Quat) => new Quaternion(q.x, q.y, q.z, q.w);
const bv = (v: Vec3) => new Vector3(v.x, v.y, v.z);
const plain = (v: { x: number; y: number; z: number; w?: number }) => (v.w === undefined ? { x: v.x, y: v.y, z: v.z } : { x: v.x, y: v.y, z: v.z, w: v.w });
function near(actual: object, expected: object, digits = 12) {
  for (const [k, v] of Object.entries(expected)) expect((actual as Record<string, number>)[k], k).toBeCloseTo(v as number, digits);
  expect(Object.keys(actual).sort()).toEqual(Object.keys(expected).sort());
}
const axisAngle = (x: number, y: number, z: number, angle: number): Quat => plain(Quaternion.RotationAxis(new Vector3(x, y, z).normalize(), angle)) as Quat;

const HALF = Math.SQRT1_2;
const rotations: Array<[string, Quat]> = [
  ['identity', { x: 0, y: 0, z: 0, w: 1 }],
  ['a quarter turn about Z', { x: 0, y: 0, z: HALF, w: HALF }],
  ['a half turn about X', { x: 1, y: 0, z: 0, w: 0 }],
  ['a half turn about Y', { x: 0, y: 1, z: 0, w: 0 }],
  ['a half turn about Z', { x: 0, y: 0, z: 1, w: 0 }],
  ['1 radian about (1, 2, 3)', axisAngle(1, 2, 3, 1)],
  ['3 radians about (−2, 1, 0.5)', axisAngle(-2, 1, 0.5, 3)],
  ['2.5 radians about (0.2, −3, 1)', axisAngle(0.2, -3, 1, 2.5)],
  ['3.1 radians about (0.1, 0.2, 2)', axisAngle(0.1, 0.2, 2, 3.1)],
];

describe('rotate and rotateInverse', () => {
  it('a quarter turn about Z takes X to Y and Y to −X', () => {
    const q = { x: 0, y: 0, z: HALF, w: HALF };
    near(rotate(q, { x: 1, y: 0, z: 0 }), { x: 0, y: 1, z: 0 });
    near(rotate(q, { x: 0, y: 1, z: 0 }), { x: -1, y: 0, z: 0 });
    near(rotateInverse(q, { x: 0, y: 1, z: 0 }), { x: 1, y: 0, z: 0 });
  });

  it.each(rotations)('%s: as Babylon rotates a vector, and back again', (_label, q) => {
    const v = { x: 1.5, y: -2.25, z: 4 };
    near(rotate(q, v), plain(bv(v).applyRotationQuaternion(bq(q))));
    near(rotateInverse(q, rotate(q, v)), v);
  });
});

describe('multiplyQuat', () => {
  it('multiplyQuat(a, b) turns by b first, then a, as Babylon\'s a.multiply(b)', () => {
    for (const [, a] of rotations) for (const [, b] of rotations) {
      near(multiplyQuat(a, b), plain(bq(a).multiply(bq(b))));
      const v = { x: 0.3, y: 1, z: -2 };
      near(rotate(multiplyQuat(a, b), v), rotate(a, rotate(b, v)));
    }
  });

  it('is not commutative: the order matters', () => {
    const a = axisAngle(1, 0, 0, 1), b = axisAngle(0, 1, 0, 1);
    expect(multiplyQuat(a, b).z).toBeCloseTo(-multiplyQuat(b, a).z, 12);
    expect(Math.abs(multiplyQuat(a, b).z)).toBeGreaterThan(0.1);
  });
});

describe('normalizeQuat, lerpVec3, slerpQuat', () => {
  it('normalizeQuat scales to unit length, and gives the identity for all zeros', () => {
    near(normalizeQuat({ x: 0, y: 0, z: 3, w: 4 }), { x: 0, y: 0, z: 0.6, w: 0.8 });
    expect(normalizeQuat({ x: 0, y: 0, z: 0, w: 0 })).toEqual({ x: 0, y: 0, z: 0, w: 1 });
  });

  it('lerpVec3 runs from a at 0 to b at 1', () => {
    const a = { x: 1, y: 2, z: 3 }, b = { x: 5, y: -2, z: 3 };
    expect(lerpVec3(a, b, 0)).toEqual(a);
    expect(lerpVec3(a, b, 1)).toEqual(b);
    expect(lerpVec3(a, b, 0.25)).toEqual({ x: 2, y: 1, z: 3 });
  });

  it('slerpQuat matches Babylon\'s Quaternion.Slerp, including between nearly equal rotations', () => {
    const pairs: Array<[Quat, Quat]> = [
      [rotations[0][1], rotations[1][1]], [rotations[5][1], rotations[6][1]], [rotations[7][1], rotations[8][1]],
      [axisAngle(0, 1, 0, 1), axisAngle(0, 1, 0, 1.01)], // dot > 0.9995: the straight-line branch
    ];
    for (const [a, b] of pairs) for (const t of [0, 0.1, 0.5, 0.9, 1]) {
      near(slerpQuat(a, b, t), plain(Quaternion.Slerp(bq(a), bq(b), t)), 6);
      expect(Math.hypot(...Object.values(slerpQuat(a, b, t)))).toBeCloseTo(1, 9);
    }
  });

  it('slerpQuat goes the shorter way round: q and −q are the same rotation', () => {
    const a = axisAngle(0, 1, 0, 0.2), b = axisAngle(0, 1, 0, 1.2);
    const negB = { x: -b.x, y: -b.y, z: -b.z, w: -b.w };
    near(slerpQuat(a, negB, 0.5), axisAngle(0, 1, 0, 0.7), 12);
    near(slerpQuat(a, b, 0.5), axisAngle(0, 1, 0, 0.7), 12);
  });
});

describe('quatFromBasis', () => {
  it.each(rotations)('%s: recovers the rotation from where it sends the axes', (_label, q) => {
    const X = rotate(q, { x: 1, y: 0, z: 0 }), Y = rotate(q, { x: 0, y: 1, z: 0 }), Z = rotate(q, { x: 0, y: 0, z: 1 });
    const got = quatFromBasis(X.x, X.y, X.z, Y.x, Y.y, Y.z, Z.x, Z.y, Z.z);
    const sign = Math.sign(got.x * q.x + got.y * q.y + got.z * q.z + got.w * q.w) || 1; // q and −q are one rotation
    near({ x: got.x * sign, y: got.y * sign, z: got.z * sign, w: got.w * sign }, q, 9);
  });

  it.each(rotations)('%s: the rows of a Babylon matrix, as Babylon reads its rotation', (_label, q) => {
    const m = Matrix.Compose(Vector3.One(), bq(q), new Vector3(7, 8, 9)).m;
    const expected = Quaternion.FromRotationMatrix(Matrix.FromArray(m));
    const got = quatFromBasis(m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]);
    const sign = Math.sign(got.x * expected.x + got.y * expected.y + got.z * expected.z + got.w * expected.w) || 1;
    near({ x: got.x * sign, y: got.y * sign, z: got.z * sign, w: got.w * sign }, plain(expected), 6);
  });
});
