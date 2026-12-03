import { randomBase62, sha256Base64Url } from '../crypto/material.js';
import { PROVON_API_KEY_PREFIX } from './api-key.js';

/** Length of the random plaintext body in base62 characters after the prefix. */
const RANDOM_CHARACTER_COUNT = 32;

export interface ProjectApiKeyMaterial {
  /** Full plaintext key, returned only once in the creation response. */
  secretKey: string;
  /** Masked form stored in the database and shown in list responses. */
  maskedSecretKey: string;
  /** Digest persisted before insertion; the hot path looks up by digest only. */
  secretKeyHash: string;
}

/** Issue a fresh project API key material set: plaintext, mask, and digest produced together. */
export async function createProjectApiKeyMaterial(): Promise<ProjectApiKeyMaterial> {
  const secretKey = `${PROVON_API_KEY_PREFIX}${randomBase62(RANDOM_CHARACTER_COUNT)}`;
  return {
    secretKey,
    maskedSecretKey: maskProjectApiKey(secretKey),
    secretKeyHash: await hashProjectApiKey(secretKey),
  };
}

/** Digest a submitted plaintext key with the same function used at issuance, so the resolver path can compare digests. */
export function hashProjectApiKey(secretKey: string): Promise<string> {
  return sha256Base64Url(secretKey);
}

/** Normalize the key label: trim surrounding whitespace; empty or whitespace-only labels fall back to null. */
export function normalizeProjectApiKeyName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function maskProjectApiKey(secretKey: string): string {
  return `${secretKey.slice(0, 14)}...${secretKey.slice(-4)}`;
}
