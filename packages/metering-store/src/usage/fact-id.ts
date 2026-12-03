/**
 * Idempotent identity for usage facts: the same business fact (organization +
 * metering meter + metered object) always resolves to one stable id.
 *
 * This id is the single shared identity source for both ledger adapters,
 * libSQL (Node) and D1 (Cloudflare Workers). The body is a fixed-width
 * 13-character base36 FNV-1a 64 digest from `fnv1a-64`. The part list is
 * JSON-encoded before hashing so part boundaries stay unforgeable and the same
 * triple always reproduces the id.
 *
 * Part order is fixed as [organizationId, meter, meteredObjectId], the
 * idempotent scope; callers must not reorder it. This module only exposes the
 * business-named `hashMeteredUsageFactId`.
 */
import { fnv1a64BigInt } from 'fnv1a-64';
import type { UsageMeter } from './meters.js';

/** Usage fact id prefix. */
const USAGE_FACT_ID_PREFIX = 'mtus';

/** Business locating triple needed to derive a fact id; volatile fields are excluded. */
export interface MeteredUsageFactKey {
  readonly organizationId: string;
  readonly meter: UsageMeter;
  readonly meteredObjectId: string;
}

/** Derive the stable id for one usage fact from the fixed-order triple. */
export function hashMeteredUsageFactId(key: MeteredUsageFactKey): string {
  const parts = [key.organizationId, key.meter, key.meteredObjectId];
  const digest = fnv1a64BigInt(JSON.stringify(parts)).toString(36).padStart(13, '0');
  return `${USAGE_FACT_ID_PREFIX}${digest}`;
}
