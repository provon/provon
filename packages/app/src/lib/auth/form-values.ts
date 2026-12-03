/**
 * Browser-safe form value normalization helpers shared by auth pages.
 *
 * These mirror the helpers that previously lived in the server-side auth page
 * module. They run in the browser so Svelte components can validate inputs
 * before calling the API client directly.
 */

import { normalizeInternalAuthCallbackPath } from '@provon/auth/paths';

export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (!email || !email.includes('@')) return null;
  return email;
}

export function normalizeRequiredString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

export function normalizeCallbackUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return normalizeInternalAuthCallbackPath(value);
}
