/**
 * One-time in-memory handoff for the plaintext project API key returned when a
 * workspace is provisioned. The key stays out of the URL and browser history
 * state: it lives in module memory until the Connect step reads it or the
 * onboarding route unmounts, so a component remount within the same navigation
 * still sees it while a reload or back/forward navigation does not.
 */
const provisionedApiKeys = new Map<string, string>();

export function rememberProvisionedApiKey(
  projectId: string,
  apiKey: string | null | undefined,
): void {
  const value = apiKey?.trim();
  if (value) provisionedApiKeys.set(projectId, value);
}

export function provisionedApiKeyFor(projectId: string): string | null {
  return provisionedApiKeys.get(projectId) ?? null;
}

export function forgetProvisionedApiKeys(): void {
  provisionedApiKeys.clear();
}
