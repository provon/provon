/**
 * Usage-limit domain identity: persisted policy row ids, reservation ids, and
 * the derived usage-event id.
 *
 * The generated policy and reservation ids use hyphen-free UUIDv7 hex bodies.
 * The derived usage-event id takes the event kind first and locator parts in
 * caller order, which defines the idempotent scope and must not be reordered;
 * repeated reports of the same event stay on one id. All prefixes are fixed
 * four-letter codes and bodies start at offset 4.
 */
import { fnv1a64BigInt } from 'fnv1a-64';
import { v7, type Version7Options } from 'uuid';

/** Usage policy row prefix (`gw` domain + `pl` entity). */
const USAGE_POLICY_ID_PREFIX = 'gwpl';
/** Usage reservation prefix (`gw` domain + `rs` entity). */
const USAGE_RESERVATION_ID_PREFIX = 'gwrs';
/** Derived usage-event prefix (`gw` domain + `ue` entity). */
const USAGE_EVENT_ID_PREFIX = 'gwue';

/** Mint a usage policy row id; tests pass uuid options for a deterministic body. */
export function createGatewayUsagePolicyId(options?: Version7Options): string {
  return `${USAGE_POLICY_ID_PREFIX}${v7(options).replace(/-/g, '')}`;
}

/** Mint a usage reservation id; tests pass uuid options for a deterministic body. */
export function createGatewayUsageReservationId(options?: Version7Options): string {
  return `${USAGE_RESERVATION_ID_PREFIX}${v7(options).replace(/-/g, '')}`;
}

/** Derive a usage-event id from the event kind followed by locator parts in caller order. */
export function hashGatewayUsageEventId(kind: string, ...parts: string[]): string {
  return `${USAGE_EVENT_ID_PREFIX}${digest([kind, ...parts])}`;
}

/** JSON-encode the part list and render a fixed-width 13-character base36 digest. */
function digest(parts: readonly string[]): string {
  return fnv1a64BigInt(JSON.stringify(parts)).toString(36).padStart(13, '0');
}
