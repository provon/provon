/**
 * Telemetry queue domain identity: gateway telemetry queue job ids, queue
 * worker ids, and the staged-payload content fingerprint.
 *
 * The generated job and worker ids use hyphen-free UUIDv7 hex bodies with
 * fixed four-letter prefixes. The payload fingerprint is a separate content
 * check (not a business id) backing read-back verification after the staging
 * blob is persisted. It keeps the dual 32-bit FNV-1a form required by the
 * on-wire staging message contract and is intentionally left hand-written.
 */
import { v7, type Version7Options } from 'uuid';

/** Gateway telemetry queue job id prefix (`gw` domain + `tj` entity). */
const TELEMETRY_JOB_ID_PREFIX = 'gwtj';
/** Queue worker id prefix (`gw` domain + `tw` entity). */
const TELEMETRY_WORKER_ID_PREFIX = 'gwtw';

/** Mint a gateway telemetry queue job id; tests pass uuid options for a deterministic body. */
export function createGatewayTelemetryJobId(options?: Version7Options): string {
  return `${TELEMETRY_JOB_ID_PREFIX}${v7(options).replace(/-/g, '')}`;
}

/** Mint the queue consumer worker id; tests pass uuid options for a deterministic body. */
export function createGatewayTelemetryWorkerId(options?: Version7Options): string {
  return `${TELEMETRY_WORKER_ID_PREFIX}${v7(options).replace(/-/g, '')}`;
}

/**
 * Compute the staged-payload content fingerprint. Strings are UTF-8 encoded;
 * Uint8Arrays are mixed as raw bytes; both forms yield the same digest.
 */
export function fingerprintGatewayTelemetryStagedPayload(body: string | Uint8Array): string {
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
  return dualFnvDigest(bytes);
}

const FNV32_OFFSET_1 = 0x811c9dc5;
const FNV32_PRIME_1 = 0x01000193;
const FNV32_OFFSET_2 = 0x01000193;
const FNV32_PRIME_2 = 0x811c9dc5;

function dualFnvDigest(bytes: Uint8Array): string {
  let h1 = FNV32_OFFSET_1;
  let h2 = FNV32_OFFSET_2;
  for (const code of bytes) {
    h1 ^= code;
    h1 = Math.imul(h1, FNV32_PRIME_1);
    h2 ^= code;
    h2 = Math.imul(h2, FNV32_PRIME_2);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}
