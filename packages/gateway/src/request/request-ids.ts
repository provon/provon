/**
 * Request-domain identity for the gateway.
 *
 * The generated request id is minted when a request enters the gateway; the
 * derived root span id pins several requests onto one trace. Both prefixes are
 * fixed four-letter codes (`gw` domain + entity code), and the body starts at
 * offset 4.
 *
 * The generated body is a hyphen-free UUIDv7 hex string from the `uuid`
 * package. The derived body is a fixed-width 13-character base36 FNV-1a 64
 * digest: the part list is JSON-encoded, which keeps part boundaries
 * unforgeable (['ab'] differs from ['a','b']) and is deterministic for the
 * same input, so repeated reports of one trace collapse onto one id.
 */
import { fnv1a64BigInt } from 'fnv1a-64';
import { v7, type Version7Options } from 'uuid';

/** Gateway request id prefix (`gw` domain + `rq` entity). */
const GATEWAY_REQUEST_ID_PREFIX = 'gwrq';
/** Trace root span id prefix (`gw` domain + `rt` entity). */
const GATEWAY_TRACE_ROOT_SPAN_ID_PREFIX = 'gwrt';

/**
 * Mint a gateway request id when the upstream does not supply one.
 *
 * Production callers omit the options; tests pass uuid `Version7Options`
 * (`msecs` + `random`) to mint a deterministic body without touching the
 * package's internal monotonic state.
 */
export function createGatewayRequestId(options?: Version7Options): string {
  return `${GATEWAY_REQUEST_ID_PREFIX}${v7(options).replace(/-/g, '')}`;
}

/** Derive the root span id for a trace from the trace id. */
export function hashGatewayTraceRootSpanId(traceId: string): string {
  return `${GATEWAY_TRACE_ROOT_SPAN_ID_PREFIX}${digest([traceId])}`;
}

/** JSON-encode the part list and render a fixed-width 13-character base36 digest. */
function digest(parts: readonly string[]): string {
  return fnv1a64BigInt(JSON.stringify(parts)).toString(36).padStart(13, '0');
}
