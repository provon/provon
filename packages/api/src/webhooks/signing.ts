/**
 * Standard Webhooks-compatible request signing (HMAC-SHA256).
 *
 * The signing secret is generated as `whsec_<base64(32 random bytes)>`; the
 * bytes after the prefix are the HMAC key. The signed string is
 * `${webhook-id}.${webhook-timestamp}.${raw body}` exactly as delivered, so
 * receivers must verify against the unparsed request bytes.
 *
 * @see https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
 */

const SECRET_PREFIX = 'whsec_';
const SIGNATURE_VERSION = 'v1';

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Generate a fresh signing secret in the Standard Webhooks `whsec_` form. */
export function generateWebhookSecret(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return `${SECRET_PREFIX}${bytesToBase64(bytes)}`;
}

function secretKeyBytes(secret: string): Uint8Array {
  const encoded = secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : secret;
  return base64ToBytes(encoded);
}

async function importSigningKey(secret: string): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey(
    'raw',
    secretKeyBytes(secret) as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

async function hmacBase64(secret: string, signedContent: string): Promise<string> {
  const key = await importSigningKey(secret);
  const signature = await globalThis.crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(signedContent) as BufferSource,
  );
  return bytesToBase64(new Uint8Array(signature));
}

export interface WebhookSignatureInput {
  secret: string;
  id: string;
  /** Unix seconds. */
  timestamp: number;
  /** Raw JSON body bytes/string that will be POSTed. */
  body: string;
}

/** Return the value for the `webhook-signature` header. */
export async function signWebhookRequest(input: WebhookSignatureInput): Promise<string> {
  const signedContent = `${input.id}.${input.timestamp}.${input.body}`;
  const signature = await hmacBase64(input.secret, signedContent);
  return `${SIGNATURE_VERSION},${signature}`;
}

/**
 * Verify a `webhook-signature` header value. Used by tests and by potential
 * receiver-side tooling; delivery itself only signs.
 */
export async function verifyWebhookSignature(input: {
  secret: string;
  id: string;
  timestamp: number;
  body: string;
  signatureHeader: string;
}): Promise<boolean> {
  const expected = await signWebhookRequest(input);
  const provided = input.signatureHeader.split(' ').map((part) => part.trim());
  return provided.some((candidate) => constantTimeEqual(candidate, expected));
}

/** Constant-time string comparison for fixed-format signature values. */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i += 1) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}
