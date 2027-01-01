export const PROVON_API_KEY_PREFIX = 'sk_provon_';

/**
 * Reach of an API key. `org` keys act on every project in the owning
 * organization (the default); `project` keys are restricted to one project.
 */
export type ApiKeyScope = 'org' | 'project';

export function extractBearerApiKey(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = value.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  return token && token.startsWith(PROVON_API_KEY_PREFIX) ? token : null;
}
