import {
  managedProviderModelIds,
  createManagedProviderProject,
  type ManagedProviderProject,
} from '@provon/gateway/routing/managed-project';
import type { GatewayProviderSecret } from '@provon/gateway/settings/schema';

/**
 * The managed provider is deployment configuration on the normal Gateway:
 * one validated static project snapshot plus its vendor credentials. Both are
 * secrets; an unset project means the managed provider does not exist on this
 * deployment (the app then hides it entirely).
 */
export interface ManagedProviderSettings {
  project: ManagedProviderProject;
  /** Public model ids served by the managed provider. */
  modelIds: string[];
}

export interface ManagedProviderEnv {
  PROVON_PROVIDER_PROJECT_JSON?: string;
  PROVON_PROVIDER_CREDENTIALS_JSON?: string;
}

export function loadManagedProvider(env: ManagedProviderEnv): ManagedProviderSettings | null {
  const projectJson = env.PROVON_PROVIDER_PROJECT_JSON?.trim();
  if (!projectJson) return null;

  const snapshot = JSON.parse(projectJson) as unknown;
  const credentials = parseCredentials(env.PROVON_PROVIDER_CREDENTIALS_JSON);
  const project = createManagedProviderProject({ snapshot, credentials });
  return { project, modelIds: managedProviderModelIds(project) };
}

function parseCredentials(text: string | undefined): Record<string, GatewayProviderSecret> {
  const parsed: unknown = JSON.parse(text || '{}');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error('PROVON_PROVIDER_CREDENTIALS_JSON must be an object');
  const credentials = parsed as Record<string, GatewayProviderSecret>;
  for (const [ref, secret] of Object.entries(credentials)) {
    if (!secret || typeof secret.apiKey !== 'string' || !secret.apiKey)
      throw new Error(`Credential ${ref} requires apiKey`);
  }
  return credentials;
}

/**
 * Public managed model names for catalog-only consumers (the control API
 * Worker), read from the snapshot without credentials. Undefined means the
 * managed provider is not configured and must stay invisible.
 */
export function managedProviderModelNames(env: ManagedProviderEnv): string[] | undefined {
  const projectJson = env.PROVON_PROVIDER_PROJECT_JSON?.trim();
  if (!projectJson) return undefined;
  const snapshot = JSON.parse(projectJson) as {
    config?: { modelPolicies?: { modelPattern?: string }[] };
  };
  const names = (snapshot.config?.modelPolicies ?? [])
    .map((rule) => rule.modelPattern?.trim().toLowerCase() ?? '')
    .filter((name) => name.startsWith('provon/'));
  return names;
}
