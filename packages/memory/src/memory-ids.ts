/**
 * Deterministic identity and fingerprint primitives for the memory domain.
 *
 * IDs use the repo-wide four-letter prefix contract: the first two letters are
 * the `mm` Memory domain code and the last two name the entity. The body is a
 * fixed-width base36 FNV-1a 64 digest so equal inputs always mint the same id,
 * which makes rule ids and content fingerprints reproducible and idempotent.
 *
 * This module has no business semantics beyond mixing; the owning modules choose
 * the prefix and the ordered parts.
 */

export const MEMORY_RECORD_PREFIX = 'mmem';
export const MEMORY_RULE_PREFIX = 'mmrl';

function fnv1a64BigInt(input: string): bigint {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = BigInt.asUintN(64, hash * prime);
  }
  return hash;
}

function digest(parts: readonly string[]): string {
  return fnv1a64BigInt(JSON.stringify(parts)).toString(36).padStart(13, '0');
}

/** Build a deterministic derived identity from a prefix and ordered parts. */
export function hashMemoryId(prefix: string, parts: readonly string[]): string {
  return `${prefix}${digest(parts)}`;
}

function randomBody(): string {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value.toString(36).padStart(13, '0').slice(-13);
}

/**
 * Mint a stable physical id for a memory row. The body is random (still the
 * fixed-width 13 base36 shape) because a memory's content fingerprint can
 * change when the statement is edited; the fingerprint remains the unique
 * natural dedup key while this id stays immutable for the row's lifetime.
 */
export function mintMemoryRecordId(): string {
  return `${MEMORY_RECORD_PREFIX}${randomBody()}`;
}

/** Stable natural identity for a built-in memory rule within a project. */
export function hashBuiltinMemoryRuleId(projectId: string, key: string): string {
  return hashMemoryId(MEMORY_RULE_PREFIX, [projectId, 'builtin', key]);
}

/**
 * Dedup fingerprint for one remembered statement. The kind is mixed in so the
 * same wording under different categories is not collapsed. Content is
 * NFKC-normalized and whitespace-collapsed before hashing so trivial formatting
 * drift does not create duplicate memories. Lowercasing is locale-independent
 * on purpose: the fingerprint is computed on both Node and Cloudflare runtimes
 * and must stay stable across default locales.
 */
export function memoryFingerprint(kind: string, content: string): string {
  const normalized = content.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  return digest(['memory', kind, normalized]);
}
