import {
  gatewayAutoRouterEnabled,
  normalizeGatewayConfig,
  normalizeGatewaySecret,
  findGatewayProviderSecret,
  parseGatewaySecretText,
  type GatewayProviderSecret,
} from '@provon/gateway/settings/schema';
import { GatewayLoadBalancer } from '@provon/gateway/routing/load-balance';
import { createGatewaySnapshotUpstreamResolver } from '@provon/gateway/routing/targets';
import { createGatewaySnapshotRoutingResolver } from '@provon/gateway/routing/project';
import type { GatewayBaseUrlPolicy } from '@provon/gateway/providers/base-url-policy';
import type { GatewayProviderManifestRegistry } from '@provon/gateway/providers/manifest-registry';
import type {
  GatewayProjectRuntimeSnapshot,
  GatewayUpstreamResolver,
} from '@provon/gateway/routing/types';
import {
  toGatewayProviderKeyRuntimeTargetProjection,
  type GatewayProviderKeyStore,
  type GatewayProviderKeyRuntimeTargetProjection,
} from '@provon/gateway/providers/keys';
import type { GatewayTargetStateStore } from '@provon/gateway/routing/target-state';
import type { GatewayRoutingResolver } from '@provon/gateway/routing/resolve';
import { decryptGatewayCredential } from '@provon/gateway/providers/credential-secrets';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import { createDrizzleGatewayProviderKeyStore } from '@provon/meta-store/gateway/provider-key-store';
import { getCachedGatewaySettings } from '@provon/meta-store/gateway/settings-store';
import { normalizeGatewaySettingsDocument } from '../settings/document.js';
import { cachedValue, cacheKey, type CacheEntry } from './ttl-map-cache.js';

export {
  createGatewayProjectRuntimeResolver,
  type GatewayProjectRuntimeResolverOptions,
} from './project-resolver.js';
const DEFAULT_CACHE_TTL_MS = 30_000;

export interface GatewayTargetProjectionCache {
  getJson<T>(key: string): Promise<T | null>;
  putJson<T>(key: string, value: T, options: { ttlMs: number }): Promise<void>;
}

export interface GatewayByokResolverOptions {
  db: MetaDb;
  credentialSecretKey: string;
  baseUrlPolicy?: GatewayBaseUrlPolicy;
  providerRegistry?: GatewayProviderManifestRegistry;
  keyStore?: GatewayProviderKeyStore;
  targetStateStore?: GatewayTargetStateStore;
  targetCacheTtlMs?: number;
  targetProjectionCache?: GatewayTargetProjectionCache;
  targetProjectionCacheTtlMs?: number;
  targetStateLoadSignals?: boolean;
  now?: () => number;
  loadBalancer?: GatewayLoadBalancer;
}
export interface GatewaySettingsResolverOptions {
  db: MetaDb;
  providerRegistry?: GatewayProviderManifestRegistry;
  settingsCacheTtlMs?: number;
  now?: () => number;
}
export interface GatewayRoutingResolverOptions extends GatewaySettingsResolverOptions {
  loadBalancer?: GatewayLoadBalancer;
  keyStore?: GatewayProviderKeyStore;
}

/** Database loading and credential decryption only; selection belongs to Gateway. */
export function createGatewayByokResolver(
  options: GatewayByokResolverOptions,
): GatewayUpstreamResolver {
  const keyStore = options.keyStore ?? createDrizzleGatewayProviderKeyStore({ db: options.db });
  const now = options.now ?? Date.now;
  const ttlMs = options.targetCacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const secrets = new Map<string, CacheEntry<GatewayProviderSecret | null>>();
  const resolveSnapshot = createGatewaySnapshotUpstreamResolver({
    providerRegistry: options.providerRegistry,
    baseUrlPolicy: options.baseUrlPolicy,
    targetStateStore: options.targetStateStore,
    includeLiveLoadSignals: options.targetStateLoadSignals,
    loadBalancer: options.loadBalancer,
    now,
    resolveCredential: ({ credential, target, requestContext }) =>
      cachedValue({
        cache: secrets,
        key: cacheKey(requestContext.projectId, credential.id, String(credential.updatedAt)),
        nowMs: now(),
        ttlMs,
        load: async () =>
          parseCredential(
            await decryptGatewayCredential({
              authSecret: options.credentialSecretKey,
              projectId: requestContext.projectId,
              credentialId: credential.id,
              encryptedSecret: credential.secret,
            }),
            target.provider,
          ),
      }),
  });
  return async (input) => {
    if (input.authType && input.authType !== 'byok') return null;
    if (input.runtimeSnapshot) return resolveSnapshot(input);
    const config = await loadConfig(options, input.requestContext.projectId, now(), ttlMs);
    if (!config) return null;
    const targets = await loadTargets({
      keyStore,
      cache: options.targetProjectionCache,
      ttlMs: options.targetProjectionCacheTtlMs ?? ttlMs,
      nowMs: now(),
      organizationId: input.requestContext.organizationId,
      projectId: input.requestContext.projectId,
      provider: input.provider,
    });
    return resolveSnapshot({
      ...input,
      runtimeSnapshot: snapshotFor(input.requestContext, config, targets),
    });
  };
}

export function createGatewayRoutingResolver(
  options: GatewayRoutingResolverOptions,
): GatewayRoutingResolver {
  const now = options.now ?? Date.now;
  const ttlMs = options.settingsCacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const keyStore = options.keyStore ?? createDrizzleGatewayProviderKeyStore({ db: options.db });
  const targets = new Map<string, CacheEntry<GatewayProviderKeyRuntimeTargetProjection[]>>();
  const resolveSnapshot = createGatewaySnapshotRoutingResolver({
    loadBalancer: options.loadBalancer,
  });
  return async (input) => {
    if (input.runtimeSnapshot) return resolveSnapshot(input);
    const config = await loadConfig(options, input.requestContext.projectId, now(), ttlMs);
    if (!config) return null;
    const runtimeTargets = gatewayAutoRouterEnabled(config)
      ? await cachedValue({
          cache: targets,
          key: cacheKey(input.requestContext.organizationId, input.requestContext.projectId),
          nowMs: now(),
          ttlMs,
          load: async () =>
            (
              await keyStore.listEnabled({
                organizationId: input.requestContext.organizationId,
                projectId: input.requestContext.projectId,
                authType: 'byok',
              })
            ).map(toGatewayProviderKeyRuntimeTargetProjection),
        })
      : [];
    return resolveSnapshot({
      ...input,
      runtimeSnapshot: snapshotFor(input.requestContext, config, runtimeTargets),
    });
  };
}

async function loadConfig(
  options: GatewaySettingsResolverOptions | GatewayByokResolverOptions,
  projectId: string,
  nowMs: number,
  ttlMs: number,
) {
  const settings = await getCachedGatewaySettings(options.db, { projectId }, { nowMs, ttlMs });
  if (!settings?.enabled) return null;
  // Raw config JSON is composed/normalized at the API assembly boundary.
  return normalizeGatewaySettingsDocument(settings.config, options.providerRegistry);
}

function snapshotFor(
  context: { organizationId: string; projectId: string },
  config: ReturnType<typeof normalizeGatewayConfig>,
  targets: GatewayProviderKeyRuntimeTargetProjection[],
): GatewayProjectRuntimeSnapshot {
  return {
    ...context,
    enabled: true,
    config,
    targets,
    observability: { traceCapture: { mode: 'off' } },
    plugins: [],
    usagePolicies: [],
    updatedAt: null,
  };
}

async function loadTargets(input: {
  keyStore: GatewayProviderKeyStore;
  cache?: GatewayTargetProjectionCache;
  ttlMs: number;
  nowMs: number;
  organizationId: string;
  projectId: string;
  provider: string;
}): Promise<GatewayProviderKeyRuntimeTargetProjection[]> {
  const key = ['gateway:target-projection', input.organizationId, input.projectId, input.provider]
    .map(encodeURIComponent)
    .join(':');
  if (input.cache && input.ttlMs > 0) {
    const cached = await input.cache
      .getJson<CacheEntry<GatewayProviderKeyRuntimeTargetProjection[]>>(key)
      .catch(() => null);
    if (cached && cached.expiresAt > input.nowMs && Array.isArray(cached.value))
      return cached.value;
  }
  const value = (
    await input.keyStore.listEnabled({
      organizationId: input.organizationId,
      projectId: input.projectId,
      provider: input.provider,
      authType: 'byok',
    })
  ).map(toGatewayProviderKeyRuntimeTargetProjection);
  if (input.cache && input.ttlMs > 0)
    await input.cache
      .putJson(key, { value, expiresAt: input.nowMs + input.ttlMs }, { ttlMs: input.ttlMs })
      .catch(() => undefined);
  return value;
}

function parseCredential(text: string, provider: string): GatewayProviderSecret | null {
  const configured = findGatewayProviderSecret(parseGatewaySecretText(text), provider);
  if (configured) return configured;
  try {
    return (
      normalizeGatewaySecret({ providers: { [provider]: JSON.parse(text) } }).providers[provider] ??
      null
    );
  } catch {
    return null;
  }
}
