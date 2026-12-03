/**
 * Attempt-domain identity: the client span id for each upstream attempt.
 *
 * The fixed part order is [request span id, attempt index, provider name]; the
 * order defines the idempotent scope and callers must not reorder it. Retries
 * of the same attempt therefore share one span id for cross-report collapsing.
 * The prefix is a fixed four-letter code and the body starts at offset 4.
 */
import { fnv1a64BigInt } from 'fnv1a-64';

/** Attempt span id prefix (`gw` domain + `at` entity). */
const ATTEMPT_SPAN_ID_PREFIX = 'gwat';

export interface GatewayAttemptSpanIdInput {
  readonly requestSpanId: string;
  readonly index: number;
  readonly provider: string;
}

/** Derive the span id for one upstream attempt. */
export function hashGatewayAttemptSpanId(input: GatewayAttemptSpanIdInput): string {
  const parts = [input.requestSpanId, String(input.index), input.provider];
  return `${ATTEMPT_SPAN_ID_PREFIX}${digest(parts)}`;
}

/** JSON-encode the part list and render a fixed-width 13-character base36 digest. */
function digest(parts: readonly string[]): string {
  return fnv1a64BigInt(JSON.stringify(parts)).toString(36).padStart(13, '0');
}
