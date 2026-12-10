import { describe, it, expect } from 'vitest';
import { Density, defineDensity, densityOf, listDensities } from '../densities.js';

describe('named densities', () => {
  it('ships common materials in kg/m³', () => {
    expect(Density.WATER).toBe(1000);
    expect(Density.STEEL).toBe(7850);
    expect(Density.AIR).toBeCloseTo(1.225);
    for (const value of Object.values(Density)) expect(value).toBeGreaterThan(0);
  });

  it('looks built-in names up case-insensitively', () => {
    expect(densityOf('steel')).toBe(Density.STEEL);
    expect(densityOf('Gold')).toBe(Density.GOLD);
  });

  it('lets users add and override names, returning the value for inline use', () => {
    expect(defineDensity('Balsa-Test', 150)).toBe(150);
    expect(densityOf('balsa-test')).toBe(150);
    defineDensity('balsa-test', 170);
    expect(densityOf('BALSA-TEST')).toBe(170);
    expect(listDensities()['balsa-test']).toBe(170);
    expect(listDensities().steel).toBe(Density.STEEL);
  });

  it('rejects unknown names and impossible values instead of guessing', () => {
    expect(() => densityOf('unobtainium')).toThrow(/Unknown density "unobtainium".*steel/);
    expect(() => defineDensity('bad', -1)).toThrow(RangeError);
    expect(() => defineDensity('bad', Number.NaN)).toThrow(RangeError);
  });
});
