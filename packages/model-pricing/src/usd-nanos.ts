/**
 * USD amounts stored as integer nanos.
 *
 * Money is persisted as `*_usd_nanos` integer columns so arithmetic stays exact;
 * these helpers convert at the boundary. `roundUsd` trims the floating-point
 * residue that division reintroduces.
 */
const USD_NANOS_PER_USD = 1_000_000_000;

function assertSafeUsdNanos(value: number, name: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${name} must be a safe integer USD nanos value`);
  }
}

export function usdToUsdNanos(value: number, name = 'usd'): number {
  if (!Number.isFinite(value)) throw new Error(`${name} must be a finite USD value`);
  const nanos = Math.round(value * USD_NANOS_PER_USD);
  assertSafeUsdNanos(nanos, name);
  return nanos;
}

export function usdNanosToUsd(value: number, name = 'usdNanos'): number {
  assertSafeUsdNanos(value, name);
  return roundUsd(value / USD_NANOS_PER_USD);
}

/** Drops floating-point residue past the precision USD nanos can represent. */
export function roundUsd(value: number): number {
  return Number(value.toFixed(9));
}
