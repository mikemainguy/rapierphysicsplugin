import { describe, it, expect } from 'vitest';
import { CombineMode, combineModeMismatch, Restitution, Friction } from '../materials.js';

const { GEOMETRIC_MEAN: GEO, MINIMUM: MIN, MAXIMUM: MAX, ARITHMETIC_MEAN: AVG, MULTIPLY: MUL } = CombineMode;

describe('combine modes', () => {
  it('agrees with Babylon for equal modes (but geometric mean) and most mixed pairs', () => {
    for (const m of [MIN, MAX, AVG, MUL]) expect(combineModeMismatch(m, m)).toBeNull();
    for (const [a, b] of [[MIN, MAX], [MIN, MUL], [MIN, GEO], [MAX, GEO], [AVG, MUL], [AVG, GEO], [MUL, GEO]]) {
      expect(combineModeMismatch(a, b)).toBeNull();
      expect(combineModeMismatch(b, a)).toBeNull();
    }
  });

  it('reports the pairs Rapier combines differently', () => {
    expect(combineModeMismatch(AVG, MAX)).toEqual({ babylon: 'arithmetic mean', rapier: 'maximum' });
    expect(combineModeMismatch(MIN, AVG)).toEqual({ babylon: 'arithmetic mean', rapier: 'minimum' });
    expect(combineModeMismatch(MUL, MAX)).toEqual({ babylon: 'multiply', rapier: 'maximum' });
    expect(combineModeMismatch(GEO, GEO)).toEqual({ babylon: 'geometric mean', rapier: 'arithmetic mean' });
  });
});

describe('reference tables', () => {
  it('holds plausible values', () => {
    for (const v of Object.values(Restitution)) expect(v).toBeGreaterThanOrEqual(0), expect(v).toBeLessThanOrEqual(1);
    for (const v of Object.values(Friction)) expect(v).toBeGreaterThanOrEqual(0);
    expect(Friction.ICE).toBeLessThan(Friction.RUBBER);
    expect(Restitution.CLAY).toBeLessThan(Restitution.SUPERBALL);
  });
});
