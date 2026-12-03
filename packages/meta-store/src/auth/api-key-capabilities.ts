import {
  DEFAULT_PROJECT_API_KEY_CAPABILITIES,
  isApiKeyCapability,
  type ApiKeyCapability,
} from '@provon/auth/credentials/api-key-capabilities';

export function normalizeProjectApiKeyCapabilities(value: unknown): readonly ApiKeyCapability[] {
  if (!Array.isArray(value)) return DEFAULT_PROJECT_API_KEY_CAPABILITIES;
  // Previously a hand-written 13-branch equality chain — a third copy of the
  // capability list, free to fall out of step with the other two.
  if (!value.every(isApiKeyCapability)) return [];
  return [...new Set(value)];
}
