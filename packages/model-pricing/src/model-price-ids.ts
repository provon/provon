/**
 * Model-pricing domain identity factories: random IDs for project custom
 * prices, project price overrides, pricing tiers, and per-tier price rows.
 *
 * Each id is a fixed four-letter prefix plus a hyphen-free UUIDv7 hex body
 * rendered by the `uuid` package. Production callers omit the options; tests
 * pass uuid `Version7Options` (`msecs` + `random`) to reproduce a body. This
 * module exports only named business factories, so neither persistence nor
 * route layers can splice prefixes on their own.
 */
import { v7, type Version7Options } from 'uuid';

/** Frozen prefix table per entity; new entities may only be appended here. */
const MODEL_PRICE_ID_PREFIX = {
  customDefinition: 'mpmd',
  overrideDefinition: 'mpov',
  pricingTier: 'mptr',
  tierPrice: 'mppr',
} as const;

/** Build a prefix plus a 32-character hyphen-free v7 hex body. */
function mintPrefixed(prefix: string, options?: Version7Options): string {
  return `${prefix}${v7(options).replace(/-/g, '')}`;
}

/** Organization custom model price definition ID: `mpmd` prefix. */
export function createOrgCustomModelPriceId(options?: Version7Options): string {
  return mintPrefixed(MODEL_PRICE_ID_PREFIX.customDefinition, options);
}

/** Organization model price override definition ID: `mpov` prefix. */
export function createOrgModelPriceOverrideId(options?: Version7Options): string {
  return mintPrefixed(MODEL_PRICE_ID_PREFIX.overrideDefinition, options);
}

/** Pricing tier row ID: `mptr` prefix. */
export function createPricingTierId(options?: Version7Options): string {
  return mintPrefixed(MODEL_PRICE_ID_PREFIX.pricingTier, options);
}

/** Per-tier price row ID: `mppr` prefix. */
export function createPricingTierPriceId(options?: Version7Options): string {
  return mintPrefixed(MODEL_PRICE_ID_PREFIX.tierPrice, options);
}
