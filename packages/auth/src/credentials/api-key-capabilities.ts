/**
 * The concrete API key capability vocabulary.
 *
 * This lives in `@provon/auth` because the names are product-facing API
 * vocabulary, not primitives: adding one is an auth-domain product decision.
 *
 * The array is the single source of truth and the union is derived from it, so
 * a new capability is one edit rather than two that can disagree.
 */
export const ALL_API_KEY_CAPABILITIES = [
  'telemetry:ingest',
  'telemetry:read',
  'diagnostics:read',
  'diagnostics:write',
  'rules:read',
  'rules:write',
  'memory:read',
  'memory:write',
  'gateway:invoke',
  'gateway:manage',
  'guard:invoke',
  'mcp:invoke',
  'mcp:manage',
  'model-pricing:read',
  'model-pricing:write',
  'workspace:read',
  'workspace:write',
  'models:manage',
] as const;

export type ApiKeyCapability = (typeof ALL_API_KEY_CAPABILITIES)[number];

/** Capabilities granted to a project API key when none are specified. */
export const DEFAULT_PROJECT_API_KEY_CAPABILITIES = [
  'telemetry:ingest',
  'telemetry:read',
  'diagnostics:read',
  'rules:read',
  'memory:read',
  // The file-first MEMORY.md loop syncs workspace entries into the store, so
  // the default project key may upsert memories. Keys that should be read-only
  // can still be created with an explicit capability set.
  'memory:write',
  'gateway:invoke',
  'guard:invoke',
  'model-pricing:read',
  'workspace:read',
] as const satisfies readonly ApiKeyCapability[];

export function isApiKeyCapability(value: unknown): value is ApiKeyCapability {
  return (
    typeof value === 'string' && (ALL_API_KEY_CAPABILITIES as readonly string[]).includes(value)
  );
}

/**
 * Whether an API key actor carries `capability`.
 *
 * This is the point where a capability string is interpreted, and interpreting
 * it requires the vocabulary this module owns. Accepting arbitrary strings here
 * would let misspelled capabilities type-check and silently deny—or grant—access.
 */
export function actorHasApiKeyCapability(
  actor: { type: string; apiKeyCapabilities?: readonly string[] },
  capability: ApiKeyCapability,
): boolean {
  return actor.type === 'api_key' && Boolean(actor.apiKeyCapabilities?.includes(capability));
}
