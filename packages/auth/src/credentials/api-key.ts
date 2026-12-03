export const PROVON_API_KEY_PREFIX = 'sk_provon_';

export function extractBearerApiKey(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = value.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  return token && token.startsWith(PROVON_API_KEY_PREFIX) ? token : null;
}
