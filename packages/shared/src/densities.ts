/**
 * Densities of common materials, in kg/m³, for `shape.density = Density.STEEL`.
 * A body's mass is its shapes' volume × density (unless a mass is set), so a
 * 1 m steel cube weighs 7850 kg. Values assume a scene in metres.
 *
 * Density sets mass only. There is no air drag or buoyancy, so in this
 * simulation a feather falls as fast as steel; density matters when bodies
 * collide, push each other or are joined.
 *
 * Values are typical room-temperature figures; real materials vary by a few percent.
 */
export const Density = {
  /** Helium at sea level, 15 °C: lighter than air, so a helium balloon rises. */
  HELIUM: 0.169,
  /** Air at sea level, 15 °C. */
  AIR: 1.225,
  /** Loose feathers, as in a pillow: the feathers plus the air between them. Approximate. */
  FEATHERS: 2.5,
  /** Expanded polystyrene foam. */
  FOAM: 30,
  BALSA: 160,
  CORK: 240,
  PINE: 500,
  OAK: 750,
  ICE: 917,
  WATER: 1000,
  /** ABS-type plastic. */
  PLASTIC: 1050,
  RUBBER: 1100,
  CONCRETE: 2400,
  GLASS: 2500,
  ALUMINIUM: 2700,
  /** Granite-type stone. */
  STONE: 2700,
  STEEL: 7850,
  IRON: 7870,
  COPPER: 8960,
  LEAD: 11340,
  GOLD: 19300,
} as const;

export type DensityName = keyof typeof Density;

const registry = new Map<string, number>(
  Object.entries(Density).map(([name, value]) => [name.toLowerCase(), value]),
);

/**
 * Adds a named density (kg/m³), or replaces one, for later lookup with
 * densityOf. Names are case-insensitive. Returns the value, so it can be used
 * inline: `shape.density = defineDensity('balsa', 160)`.
 */
export function defineDensity(name: string, kgPerCubicMetre: number): number {
  if (!Number.isFinite(kgPerCubicMetre) || kgPerCubicMetre < 0) {
    throw new RangeError(`Density for "${name}" must be a finite number >= 0 (kg/m³), got ${kgPerCubicMetre}`);
  }
  registry.set(name.toLowerCase(), kgPerCubicMetre);
  return kgPerCubicMetre;
}

/**
 * The density (kg/m³) registered under a name: a built-in one such as
 * 'steel', or one added with defineDensity. Names are case-insensitive.
 * Throws for an unknown name, so a typo doesn't silently give a default.
 */
export function densityOf(name: string): number {
  const value = registry.get(name.toLowerCase());
  if (value === undefined) {
    throw new RangeError(`Unknown density "${name}". Known: ${[...registry.keys()].join(', ')}`);
  }
  return value;
}

/** Every registered name with its density (kg/m³), built-in and user-defined. */
export function listDensities(): Record<string, number> {
  return Object.fromEntries(registry);
}
