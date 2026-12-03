/**
 * Deterministic, irreversible keyed-hash pseudonymization.
 *
 * This is the industry `crypto hash` de-identification primitive (Google Cloud
 * DLP `cryptoHashConfig`, Microsoft Presidio `hash`): HMAC-SHA-256 keyed by a
 * deployment secret, rendered as one fixed-length opaque surrogate
 * `h<keyId>.<base64url>` for every category, secrets included.
 *
 * Properties:
 * - Deterministic: with the same key version, the same source value maps to the
 *   same surrogate across requests and instances, so shared prompt prefixes
 *   stay byte-identical and upstream prefix/KV caches keep hitting.
 * - One-way: HMAC with no stored mapping means nothing can reverse a surrogate;
 *   there is no client unmask path.
 * - Type-erasing: the surrogate has no email/card/SSN/IP shape, so it cannot
 *   collide with a real person's data, cannot leave the provider network as a
 *   deliverable address, and is never re-detected as a fresh leak.
 * - Versioned: the key id embedded in the prefix identifies the derivation
 *   version; rotating id + secret re-bases every surrogate without ambiguity.
 *
 * This is GDPR Art. 4(5) pseudonymization (still personal data when combined
 * with the key holder), not anonymization: deployment-wide determinism buys
 * referential integrity at the cost of cross-request linkability.
 */

/**
 * Deterministic, irreversible keyed-hash pseudonymization.
 *
 * This is the industry `crypto hash` de-identification primitive (Google Cloud
 * DLP `cryptoHashConfig`, Microsoft Presidio `hash`): HMAC-SHA-256 keyed by a
 * deployment secret, rendered as one fixed-length opaque surrogate
 * `h<keyId>.<base64url>` for every category, secrets included.
 *
 * Properties:
 * - Deterministic: with the same key version, the same source value maps to the
 *   same surrogate across requests and instances, so shared prompt prefixes
 *   stay byte-identical and upstream prefix/KV caches keep hitting.
 * - One-way: HMAC with no stored mapping means nothing can reverse a surrogate;
 *   there is no client unmask path.
 * - Type-erasing: the surrogate has no email/card/SSN/IP shape, so it cannot
 *   collide with a real person's data, cannot leave the provider network as a
 *   deliverable address, and is never re-detected as a fresh leak.
 * - Versioned: the key id embedded in the prefix identifies the derivation
 *   version; rotating id + secret re-bases every surrogate without ambiguity.
 *
 * This is GDPR Art. 4(5) pseudonymization (still personal data when combined
 * with the key holder), not anonymization: deployment-wide determinism buys
 * referential integrity at the cost of cross-request linkability.
 */

const HMAC_ALGORITHM = { name: 'HMAC', hash: 'SHA-256' } as const;
/** 18 HMAC bytes → 24 base64url characters, constant width for every value. */
const SURROGATE_BYTES = 18;
const KEY_ID_PATTERN = /^[a-z0-9]{1,8}$/;

export interface KeyedPseudonymKey {
  /** Version tag rendered in every surrogate prefix (`h<id>.`). */
  id: string;
  /** Deployment HMAC secret. */
  secret: string;
}

/**
 * Pre-derived value replacement for the synchronous redaction hot path. The
 * caller primes every match of one exchange asynchronously, then looks each
 * replacement up synchronously. Returns null when no replacement was primed.
 */
export interface SensitiveValueReplacer {
  replacementFor(category: string, value: string): string | null;
  prime(matches: ReadonlyArray<{ category: string; value: string }>): Promise<void>;
}

export function assertKeyedPseudonymKey(key: unknown): asserts key is KeyedPseudonymKey {
  if (
    !key ||
    typeof key !== 'object' ||
    typeof (key as KeyedPseudonymKey).id !== 'string' ||
    typeof (key as KeyedPseudonymKey).secret !== 'string' ||
    !(key as KeyedPseudonymKey).secret
  ) {
    throw new Error('pseudonymization key must be { id: string, secret: non-empty string }');
  }
  const { id } = key as KeyedPseudonymKey;
  if (!KEY_ID_PATTERN.test(id)) {
    throw new Error(
      `pseudonymization key id must match ${KEY_ID_PATTERN.source} (lowercase alphanumeric, 1-8 chars), got ${JSON.stringify(id)}`,
    );
  }
}

/**
 * Builds the deployment-wide keyed pseudonymizer for one key version.
 */
export async function createKeyedPseudonymizer(
  key: KeyedPseudonymKey,
): Promise<SensitiveValueReplacer> {
  assertKeyedPseudonymKey(key);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(key.secret),
    HMAC_ALGORITHM,
    false,
    ['sign'],
  );

  const derive = async (category: string, value: string): Promise<string> => {
    // The id binds the derivation to the key version as well as the secret.
    const data = new TextEncoder().encode(`${key.id}\u0000${category}\u0000${value}`);
    const signature = new Uint8Array(await crypto.subtle.sign(HMAC_ALGORITHM, cryptoKey, data));
    return `h${key.id}.${base64Url(signature.subarray(0, SURROGATE_BYTES))}`;
  };

  // HMAC is async, the redaction path is sync: derive once per distinct value
  // during prime() and serve the rest from this memo.
  const cache = new Map<string, string>();

  return {
    async prime(matches): Promise<void> {
      const distinct = new Map<string, { category: string; value: string }>();
      for (const match of matches) {
        distinct.set(`${match.category}:${match.value}`, match);
      }
      await Promise.all(
        [...distinct.values()].map(async (match) => {
          cache.set(`${match.category}:${match.value}`, await derive(match.category, match.value));
        }),
      );
    },

    replacementFor(category, value): string | null {
      return cache.get(`${category}:${value}`) ?? null;
    },
  };
}

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}
