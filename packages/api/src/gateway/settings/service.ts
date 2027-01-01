import {
  decryptGatewaySettingsSecret,
  encryptGatewaySettingsSecret,
} from '@provon/gateway/settings/secrets';
import type {
  GatewayProviderKeyManagementRecord,
  GatewayProviderKeyManagementStore,
} from '@provon/gateway/providers/keys';
import {
  assertAllowedGatewayProviderBaseUrl,
  type GatewayBaseUrlPolicy,
} from '@provon/gateway/providers/base-url-policy';
import {
  defaultGatewayProviderManifestRegistry,
  type GatewayProviderManifestRegistry,
} from '@provon/gateway/providers/manifest-registry';
import {
  mergeGatewaySecrets,
  parseGatewaySecretText,
  removeGatewaySecrets,
  serializeGatewaySecret,
  type GatewayIntegrationConfig,
  type GatewaySettingsRecord,
} from '@provon/gateway/settings/schema';
import type { GatewaySettingsStore } from '@provon/gateway/settings/store';
import { normalizeGatewaySettingsDocument, type GatewaySettingsDocument } from './document.js';
import type { SessionUser } from '@provon/tenancy/session-user';
import {
  assertOrganizationPermission,
  assertProjectOrganizationId,
} from '../../auth/session-authorization.js';

export interface GatewaySettingsServiceOptions {
  store: GatewaySettingsStore<GatewaySettingsDocument>;
  credentialSecretKey: string;
  providerKeyManager?: GatewayProviderKeyManagementStore;
  baseUrlPolicy?: GatewayBaseUrlPolicy;
  providerRegistry?: GatewayProviderManifestRegistry;
}

/**
 * Gateway settings are organization configuration: one settings document
 * (providers, routing policies, observability) applies to every project in the
 * organization.
 */
export class GatewaySettingsService {
  private readonly store: GatewaySettingsStore<GatewaySettingsDocument>;
  private readonly credentialSecretKey: string;
  private readonly providerKeyManager?: GatewayProviderKeyManagementStore;
  private readonly baseUrlPolicy: GatewayBaseUrlPolicy;
  private readonly providerRegistry: GatewayProviderManifestRegistry;

  constructor(options: GatewaySettingsServiceOptions) {
    this.store = options.store;
    this.credentialSecretKey = options.credentialSecretKey;
    this.providerKeyManager = options.providerKeyManager;
    this.baseUrlPolicy = options.baseUrlPolicy ?? {};
    this.providerRegistry = options.providerRegistry ?? defaultGatewayProviderManifestRegistry;
  }

  async getForUser(user: SessionUser, organizationId: string) {
    assertOrganizationPermission(user, organizationId, 'organization:read');
    const record = await this.store.get({ organizationId });
    return record ? this.withConfiguredProviders(record, organizationId) : null;
  }

  /** Project-qualified read for routes that already carry a project id. */
  getForProjectUser(user: SessionUser, projectId: string) {
    const organizationId = assertProjectOrganizationId(user, projectId);
    return this.getForUser(user, organizationId);
  }

  /** Organization-scoped read for API-key callers; the route owns authorization. */
  getSettingsForOrganization(
    organizationId: string,
  ): Promise<GatewaySettingsRecord<GatewaySettingsDocument> | null> {
    return this.store.get({ organizationId });
  }

  async updateForUser(
    user: SessionUser,
    organizationId: string,
    input: {
      enabled: boolean;
      config: unknown;
      secret?: string | null;
      removeProviders?: string[];
    },
  ) {
    assertOrganizationPermission(user, organizationId, 'organization:update');
    const config = normalizeGatewaySettingsDocument(input.config, this.providerRegistry);
    await this.assertAllowedProviderBaseUrls(config);

    const secret =
      typeof input.secret === 'string' && input.secret.trim() ? input.secret.trim() : null;
    const nextSecret = await this.secretPatch(organizationId, {
      secret,
      removeProviders: input.removeProviders ?? [],
    });
    const encryptedSecret =
      nextSecret === undefined
        ? undefined
        : nextSecret
          ? await encryptGatewaySettingsSecret({
              authSecret: this.credentialSecretKey,
              organizationId,
              secret: nextSecret,
            })
          : null;

    const record = await this.store.upsert({
      organizationId,
      enabled: input.enabled,
      config,
      encryptedSecret,
    });
    return this.withConfiguredProviders(record, organizationId);
  }

  deleteForUser(user: SessionUser, organizationId: string) {
    assertOrganizationPermission(user, organizationId, 'organization:update');
    return this.store.delete({ organizationId });
  }

  private async secretPatch(
    organizationId: string,
    input: { secret: string | null; removeProviders: readonly string[] },
  ): Promise<string | null | undefined> {
    if (!input.secret && input.removeProviders.length === 0) return undefined;

    const existing = await this.getExistingSecret(organizationId);
    const withoutRemoved = removeGatewaySecrets(existing, input.removeProviders);
    const next = input.secret
      ? mergeGatewaySecrets(withoutRemoved, parseGatewaySecretText(input.secret))
      : withoutRemoved;

    return Object.keys(next.providers).length > 0 ? serializeGatewaySecret(next) : null;
  }

  private async getExistingSecret(organizationId: string) {
    const existingEncrypted = await this.store.getEncryptedSecret({ organizationId });
    if (!existingEncrypted) return { providers: {} };
    return parseGatewaySecretText(
      await decryptGatewaySettingsSecret({
        authSecret: this.credentialSecretKey,
        organizationId,
        encryptedSecret: existingEncrypted,
      }),
    );
  }

  private async withConfiguredProviders(record: GatewaySettingsRecord, organizationId: string) {
    const providerKeyProviders = await this.configuredProvidersFromProviderKeys(organizationId);
    if (providerKeyProviders) return { ...record, configuredProviders: providerKeyProviders };

    const encryptedSecret = await this.store.getEncryptedSecret({ organizationId });
    if (!encryptedSecret) return { ...record, configuredProviders: [] };

    const secretText = await decryptGatewaySettingsSecret({
      authSecret: this.credentialSecretKey,
      organizationId,
      encryptedSecret,
    });
    const secret = parseGatewaySecretText(secretText);
    return {
      ...record,
      configuredProviders: Object.keys(secret.providers).sort(),
    };
  }

  private async configuredProvidersFromProviderKeys(
    organizationId: string,
  ): Promise<string[] | null> {
    if (!this.providerKeyManager) return null;
    const keys = await this.providerKeyManager.list({
      organizationId,
      includeDisabled: false,
    });
    return keys
      .filter(providerKeyIsReady)
      .map((key) => key.provider)
      .filter((provider, index, all) => all.indexOf(provider) === index)
      .sort();
  }

  private async assertAllowedProviderBaseUrls(config: GatewayIntegrationConfig): Promise<void> {
    for (const providerConfig of config.providers) {
      const definition = this.providerRegistry.manifest(providerConfig.provider);
      if (!definition) throw new Error(`Unknown provider: ${providerConfig.provider}`);
      const baseUrl = providerConfig.baseUrl ?? definition.defaultBaseUrl;
      // Providers with no fixed default endpoint (requiresBaseUrl) are wired by
      // deployment configuration, not by provider-key settings.
      if (!baseUrl) continue;
      await assertAllowedGatewayProviderBaseUrl(providerConfig.provider, baseUrl, {
        ...this.baseUrlPolicy,
        providerRegistry: this.providerRegistry,
      });
    }
  }
}

function providerKeyIsReady(key: GatewayProviderKeyManagementRecord): boolean {
  if (!key.enabled) return false;
  if (key.authType !== 'byok') return true;
  if (key.authScheme?.kind === 'none') return true;
  return key.credentials.some((credential) => credential.enabled && credential.hasSecret);
}
