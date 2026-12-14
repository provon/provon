import type { GatewayDb } from '../db/scopes.js';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import {
  createGatewayModelBindingId,
  createGatewayProviderCredentialId,
  createGatewayProviderKeyId,
} from '@provon/gateway/providers/key-ids';
import {
  decryptGatewayCredential,
  encryptGatewayCredential,
  maskGatewayCredentialSecret,
} from '@provon/gateway/providers/credential-secrets';
import type {
  CreateGatewayProviderCredentialInput,
  CreateGatewayProviderKeyInput,
  DeleteGatewayProviderKeyModelBindingInput,
  GatewayProviderCredentialManagementRecord,
  GatewayProviderCredentialRecord,
  GatewayProviderKeyManagementListInput,
  GatewayProviderKeyManagementRecord,
  GatewayProviderKeyManagementStore,
  GatewayProviderKeyListStore,
  GatewayProviderKeyStore,
  GatewayProviderKeyWithCredentials,
  GatewayProviderKeyModelBindingRecord,
  ListGatewayProviderKeysInput,
  UpdateGatewayProviderCredentialInput,
  UpdateGatewayProviderKeyInput,
  UpsertGatewayProviderKeyModelBindingInput,
} from '@provon/gateway/providers/keys';
import type { GatewayCapabilityMatrixResolver } from '@provon/gateway/providers/capabilities';
import type { GatewayProviderManifest } from '@provon/gateway/providers/types';
import { buildGatewayCapabilityMatrix } from '@provon/gateway/providers/capabilities';

import {
  gatewayProviderCredentials,
  gatewayProviderKeys,
  gatewayProviderKeyModelBindings,
} from '../schema/gateway-provider-keys.js';
import {
  mapCredential,
  mapKey,
  mapModelBinding,
  toManagementCredential,
  toManagementKey,
} from './provider-key-records.js';

export interface DrizzleGatewayProviderKeyStoreOptions {
  db: GatewayDb;
}

export interface DrizzleGatewayCapabilityMatrixResolverOptions extends DrizzleGatewayProviderKeyStoreOptions {
  manifests?: readonly GatewayProviderManifest[];
}

export interface DrizzleGatewayProviderKeyManagementStoreOptions extends DrizzleGatewayProviderKeyStoreOptions {
  credentialSecretKey: string;
  now?: () => number;
}

export class DrizzleGatewayProviderKeyStore implements GatewayProviderKeyListStore {
  constructor(private readonly db: GatewayDb) {}

  async listEnabled(
    input: ListGatewayProviderKeysInput,
  ): Promise<GatewayProviderKeyWithCredentials[]> {
    return this.list({ ...input, includeDisabled: false });
  }

  async list(input: ListGatewayProviderKeysInput): Promise<GatewayProviderKeyWithCredentials[]> {
    const keyPredicates = [
      eq(gatewayProviderKeys.orgId, input.organizationId),
      eq(gatewayProviderKeys.projectId, input.projectId),
      isNull(gatewayProviderKeys.deletedAt),
    ];
    if (!input.includeDisabled) keyPredicates.push(eq(gatewayProviderKeys.enabled, true));
    if (input.provider) keyPredicates.push(eq(gatewayProviderKeys.provider, input.provider));
    if (input.authType) keyPredicates.push(eq(gatewayProviderKeys.authType, input.authType));

    const rows = await this.db
      .select({
        key: gatewayProviderKeys,
        credential: gatewayProviderCredentials,
      })
      .from(gatewayProviderKeys)
      .leftJoin(
        gatewayProviderCredentials,
        and(
          ...keyCredentialPredicates(input),
          eq(gatewayProviderCredentials.keyId, gatewayProviderKeys.id),
        ),
      )
      .where(and(...keyPredicates))
      .orderBy(
        asc(gatewayProviderKeys.priority),
        asc(gatewayProviderKeys.displayName),
        asc(gatewayProviderCredentials.priority),
        asc(gatewayProviderCredentials.id),
      );
    if (rows.length === 0) return [];

    const keys = new Map<string, GatewayProviderKeyWithCredentials>();
    for (const row of rows) {
      let key = keys.get(row.key.id);
      if (!key) {
        key = {
          ...mapKey(row.key),
          credentials: [],
          modelBindings: [],
        };
        keys.set(row.key.id, key);
      }
      if (row.credential) {
        key.credentials.push(mapCredential(row.credential));
      }
    }

    const bindingPredicates = [
      eq(gatewayProviderKeyModelBindings.orgId, input.organizationId),
      eq(gatewayProviderKeyModelBindings.projectId, input.projectId),
      inArray(gatewayProviderKeyModelBindings.keyId, [...keys.keys()]),
    ];
    if (!input.includeDisabled) {
      bindingPredicates.push(eq(gatewayProviderKeyModelBindings.enabled, true));
    }
    const bindingRows = await this.db
      .select()
      .from(gatewayProviderKeyModelBindings)
      .where(and(...bindingPredicates))
      .orderBy(asc(gatewayProviderKeyModelBindings.normalizedGatewayModelId));
    for (const row of bindingRows) {
      keys.get(row.keyId)?.modelBindings.push(mapModelBinding(row));
    }

    return [...keys.values()].filter((key) =>
      input.includeDisabled ? true : key.authScheme?.kind === 'none' || key.credentials.length > 0,
    );
  }
}

export function createDrizzleGatewayProviderKeyStore({
  db,
}: DrizzleGatewayProviderKeyStoreOptions): GatewayProviderKeyStore {
  return new DrizzleGatewayProviderKeyStore(db);
}

export class DrizzleGatewayProviderKeyManagementStore implements GatewayProviderKeyManagementStore {
  private readonly now: () => number;

  constructor(
    private readonly db: GatewayDb,
    private readonly credentialSecretKey: string,
    now: () => number = Date.now,
  ) {
    this.now = now;
  }

  async list(
    input: GatewayProviderKeyManagementListInput,
  ): Promise<GatewayProviderKeyManagementRecord[]> {
    const store = new DrizzleGatewayProviderKeyStore(this.db);
    const keys = await store.list({
      organizationId: input.organizationId,
      projectId: input.projectId,
      provider: input.provider,
      includeDisabled: input.includeDisabled ?? true,
    });
    const maskedSecretByCredentialId = await this.maskedSecretsByCredentialId(
      keys.flatMap((key) => key.credentials),
    );
    return keys.map((key) => toManagementKey(key, maskedSecretByCredentialId));
  }

  async createKey(
    input: CreateGatewayProviderKeyInput,
  ): Promise<GatewayProviderKeyManagementRecord> {
    const now = this.now();
    const id = createGatewayProviderKeyId();
    if (input.providerKind === 'custom') {
      const existing = await this.db
        .select({ id: gatewayProviderKeys.id })
        .from(gatewayProviderKeys)
        .where(
          and(
            eq(gatewayProviderKeys.orgId, input.organizationId),
            eq(gatewayProviderKeys.projectId, input.projectId),
            eq(gatewayProviderKeys.provider, input.provider),
            isNull(gatewayProviderKeys.deletedAt),
          ),
        )
        .limit(1);
      if (existing.length > 0) {
        throw new Error(`Custom Gateway provider "${input.provider}" already exists`);
      }
    }
    await this.db.insert(gatewayProviderKeys).values({
      id,
      orgId: input.organizationId,
      projectId: input.projectId,
      provider: input.provider,
      driverId: input.driverId ?? input.provider,
      providerKind: input.providerKind ?? 'preset',
      displayName: input.displayName.trim(),
      enabled: input.enabled ?? true,
      baseUrl: nullableString(input.baseUrl),
      endpointConfigJson: input.endpointConfig ?? null,
      authSchemeJson: input.authScheme ?? null,
      authType: input.authType ?? 'byok',
      priority: input.priority ?? 0,
      timeoutMs: input.timeoutMs ?? null,
      fallbackPolicyJson: input.fallbackPolicy ?? null,
      retryPolicyJson: input.retryPolicy ?? null,
      circuitBreakerPolicyJson: input.circuitBreakerPolicy ?? null,
      headerOverridesJson: input.headerOverrides ?? {},
      createdAt: now,
      updatedAt: now,
    });
    return this.getKey(input.organizationId, input.projectId, id);
  }

  async updateKey(
    input: UpdateGatewayProviderKeyInput,
  ): Promise<GatewayProviderKeyManagementRecord> {
    await this.assertKey(input.organizationId, input.projectId, input.keyId);
    const updates: Partial<typeof gatewayProviderKeys.$inferInsert> = {
      updatedAt: this.now(),
    };
    if (input.displayName !== undefined) updates.displayName = input.displayName.trim();
    if (input.enabled !== undefined) updates.enabled = input.enabled;
    if (input.baseUrl !== undefined) updates.baseUrl = nullableString(input.baseUrl);
    if (input.endpointConfig !== undefined) updates.endpointConfigJson = input.endpointConfig;
    if (input.authScheme !== undefined) updates.authSchemeJson = input.authScheme;
    if (input.authType !== undefined) updates.authType = input.authType;
    if (input.priority !== undefined) updates.priority = input.priority;
    if (input.timeoutMs !== undefined) updates.timeoutMs = input.timeoutMs;
    if (input.fallbackPolicy !== undefined) updates.fallbackPolicyJson = input.fallbackPolicy;
    if (input.retryPolicy !== undefined) updates.retryPolicyJson = input.retryPolicy;
    if (input.circuitBreakerPolicy !== undefined) {
      updates.circuitBreakerPolicyJson = input.circuitBreakerPolicy;
    }
    if (input.headerOverrides !== undefined) updates.headerOverridesJson = input.headerOverrides;

    await this.db
      .update(gatewayProviderKeys)
      .set(updates)
      .where(keyIdentity(input.organizationId, input.projectId, input.keyId));
    return this.getKey(input.organizationId, input.projectId, input.keyId);
  }

  async deleteKey(input: {
    organizationId: string;
    projectId: string;
    keyId: string;
  }): Promise<void> {
    await this.assertKey(input.organizationId, input.projectId, input.keyId);
    const now = this.now();
    await this.db
      .update(gatewayProviderKeys)
      .set({ enabled: false, deletedAt: now, updatedAt: now })
      .where(keyIdentity(input.organizationId, input.projectId, input.keyId));
  }

  async createCredential(
    input: CreateGatewayProviderCredentialInput,
  ): Promise<GatewayProviderCredentialManagementRecord> {
    await this.assertKey(input.organizationId, input.projectId, input.keyId);
    const now = this.now();
    const id = createGatewayProviderCredentialId();
    const encryptedSecret = await this.encryptCredentialSecret(input.projectId, id, input.apiKey);
    await this.db.insert(gatewayProviderCredentials).values({
      id,
      orgId: input.organizationId,
      projectId: input.projectId,
      keyId: input.keyId,
      label: nullableString(input.label),
      encryptedSecret,
      enabled: input.enabled ?? true,
      priority: input.priority ?? 0,
      createdAt: now,
      updatedAt: now,
    });
    return this.getCredential(input.organizationId, input.projectId, input.keyId, id);
  }

  async updateCredential(
    input: UpdateGatewayProviderCredentialInput,
  ): Promise<GatewayProviderCredentialManagementRecord> {
    await this.assertCredential(
      input.organizationId,
      input.projectId,
      input.keyId,
      input.credentialId,
    );
    const updates: Partial<typeof gatewayProviderCredentials.$inferInsert> = {
      updatedAt: this.now(),
    };
    if (input.label !== undefined) updates.label = nullableString(input.label);
    if (input.enabled !== undefined) updates.enabled = input.enabled;
    if (input.priority !== undefined) updates.priority = input.priority;
    if (input.apiKey !== undefined) {
      updates.encryptedSecret = await this.encryptCredentialSecret(
        input.projectId,
        input.credentialId,
        input.apiKey,
      );
    }
    await this.db
      .update(gatewayProviderCredentials)
      .set(updates)
      .where(
        credentialIdentity(input.organizationId, input.projectId, input.keyId, input.credentialId),
      );
    return this.getCredential(
      input.organizationId,
      input.projectId,
      input.keyId,
      input.credentialId,
    );
  }

  async upsertModelBinding(
    input: UpsertGatewayProviderKeyModelBindingInput,
  ): Promise<GatewayProviderKeyModelBindingRecord> {
    await this.assertKey(input.organizationId, input.projectId, input.keyId);
    const now = this.now();
    const gatewayModelId = input.gatewayModelId.trim();
    const upstreamModelId = (input.upstreamModelId ?? input.gatewayModelId).trim();
    const normalizedGatewayModelId = normalizeModel(gatewayModelId);
    const normalizedUpstreamModelId = normalizeModel(upstreamModelId);
    const existing = input.bindingId
      ? await this.selectModelBinding(
          input.organizationId,
          input.projectId,
          input.keyId,
          input.bindingId,
        )
      : await this.selectModelBindingByGatewayModel(
          input.organizationId,
          input.projectId,
          input.keyId,
          normalizedGatewayModelId,
        );
    if (existing) {
      await this.db
        .update(gatewayProviderKeyModelBindings)
        .set({
          gatewayModelId,
          normalizedGatewayModelId,
          upstreamModelId,
          normalizedUpstreamModelId,
          endpointTypesJson: input.endpointTypes ?? existing.endpointTypesJson,
          featuresJson: input.features ?? existing.featuresJson,
          metadataJson: input.metadata ?? existing.metadataJson,
          source: input.source ?? existing.source,
          enabled: input.enabled ?? existing.enabled,
          contextWindow:
            input.contextWindow !== undefined ? input.contextWindow : existing.contextWindow,
          maxOutputTokens:
            input.maxOutputTokens !== undefined ? input.maxOutputTokens : existing.maxOutputTokens,
          pricingProfileId:
            input.pricingProfileId !== undefined
              ? nullableString(input.pricingProfileId)
              : existing.pricingProfileId,
          lastSyncedAt:
            input.lastSyncedAt !== undefined ? input.lastSyncedAt : existing.lastSyncedAt,
          updatedAt: now,
        })
        .where(
          and(
            eq(gatewayProviderKeyModelBindings.id, existing.id),
            eq(gatewayProviderKeyModelBindings.orgId, input.organizationId),
            eq(gatewayProviderKeyModelBindings.projectId, input.projectId),
            eq(gatewayProviderKeyModelBindings.keyId, input.keyId),
          ),
        );
      return this.getModelBinding(input.organizationId, input.projectId, input.keyId, existing.id);
    }

    const id = createGatewayModelBindingId();
    await this.db.insert(gatewayProviderKeyModelBindings).values({
      id,
      orgId: input.organizationId,
      projectId: input.projectId,
      keyId: input.keyId,
      gatewayModelId,
      normalizedGatewayModelId,
      upstreamModelId,
      normalizedUpstreamModelId,
      endpointTypesJson: input.endpointTypes ?? [],
      featuresJson: input.features ?? [],
      metadataJson: input.metadata ?? {},
      source: input.source ?? 'manual',
      enabled: input.enabled ?? true,
      contextWindow: input.contextWindow ?? null,
      maxOutputTokens: input.maxOutputTokens ?? null,
      pricingProfileId: nullableString(input.pricingProfileId),
      lastSyncedAt: input.lastSyncedAt ?? null,
      createdAt: now,
      updatedAt: now,
    });
    return this.getModelBinding(input.organizationId, input.projectId, input.keyId, id);
  }

  async deleteModelBinding(input: DeleteGatewayProviderKeyModelBindingInput): Promise<void> {
    const existing = await this.selectModelBinding(
      input.organizationId,
      input.projectId,
      input.keyId,
      input.bindingId,
    );
    // Deletion is idempotent: a retried delete after a committed response (or
    // a concurrent removal) is a no-op instead of failing the surrounding
    // multi-binding save. The scoped DELETE below still guards the ownership.
    if (!existing) return;
    await this.db
      .delete(gatewayProviderKeyModelBindings)
      .where(
        and(
          eq(gatewayProviderKeyModelBindings.id, input.bindingId),
          eq(gatewayProviderKeyModelBindings.orgId, input.organizationId),
          eq(gatewayProviderKeyModelBindings.projectId, input.projectId),
          eq(gatewayProviderKeyModelBindings.keyId, input.keyId),
        ),
      );
  }

  private async getKey(
    organizationId: string,
    projectId: string,
    keyId: string,
  ): Promise<GatewayProviderKeyManagementRecord> {
    const keys = await this.list({
      organizationId,
      projectId,
      includeDisabled: true,
    });
    const key = keys.find((entry) => entry.id === keyId);
    if (!key) throw new Error('Gateway Provider Key was not found');
    return key;
  }

  private async getCredential(
    organizationId: string,
    projectId: string,
    keyId: string,
    credentialId: string,
  ): Promise<GatewayProviderCredentialManagementRecord> {
    const row = await this.assertCredential(organizationId, projectId, keyId, credentialId);
    const credential = mapCredential(row);
    const maskedSecretByCredentialId = await this.maskedSecretsByCredentialId([credential]);
    return toManagementCredential(
      credential,
      maskedSecretByCredentialId.get(credential.id) ?? null,
    );
  }

  private async getModelBinding(
    organizationId: string,
    projectId: string,
    keyId: string,
    bindingId: string,
  ): Promise<GatewayProviderKeyModelBindingRecord> {
    const row = await this.selectModelBinding(organizationId, projectId, keyId, bindingId);
    if (!row) throw new Error('Gateway Provider Key model binding was not found');
    return mapModelBinding(row);
  }

  private async assertKey(
    organizationId: string,
    projectId: string,
    keyId: string,
  ): Promise<typeof gatewayProviderKeys.$inferSelect> {
    const row = await this.db
      .select()
      .from(gatewayProviderKeys)
      .where(keyIdentity(organizationId, projectId, keyId))
      .limit(1)
      .then((rows) => rows[0]);
    if (!row) throw new Error('Gateway Provider Key was not found');
    return row;
  }

  private async assertCredential(
    organizationId: string,
    projectId: string,
    keyId: string,
    credentialId: string,
  ): Promise<typeof gatewayProviderCredentials.$inferSelect> {
    await this.assertKey(organizationId, projectId, keyId);
    const row = await this.db
      .select()
      .from(gatewayProviderCredentials)
      .where(credentialIdentity(organizationId, projectId, keyId, credentialId))
      .limit(1)
      .then((rows) => rows[0]);
    if (!row) throw new Error('Gateway Provider Credential was not found');
    return row;
  }

  private async selectModelBinding(
    organizationId: string,
    projectId: string,
    keyId: string,
    bindingId: string,
  ): Promise<typeof gatewayProviderKeyModelBindings.$inferSelect | undefined> {
    return this.db
      .select()
      .from(gatewayProviderKeyModelBindings)
      .where(
        and(
          eq(gatewayProviderKeyModelBindings.id, bindingId),
          eq(gatewayProviderKeyModelBindings.orgId, organizationId),
          eq(gatewayProviderKeyModelBindings.projectId, projectId),
          eq(gatewayProviderKeyModelBindings.keyId, keyId),
        ),
      )
      .limit(1)
      .then((rows) => rows[0]);
  }

  private async selectModelBindingByGatewayModel(
    organizationId: string,
    projectId: string,
    keyId: string,
    normalizedGatewayModelId: string,
  ): Promise<typeof gatewayProviderKeyModelBindings.$inferSelect | undefined> {
    return this.db
      .select()
      .from(gatewayProviderKeyModelBindings)
      .where(
        and(
          eq(gatewayProviderKeyModelBindings.orgId, organizationId),
          eq(gatewayProviderKeyModelBindings.projectId, projectId),
          eq(gatewayProviderKeyModelBindings.keyId, keyId),
          eq(gatewayProviderKeyModelBindings.normalizedGatewayModelId, normalizedGatewayModelId),
        ),
      )
      .limit(1)
      .then((rows) => rows[0]);
  }

  private encryptCredentialSecret(
    projectId: string,
    credentialId: string,
    apiKey: string,
  ): Promise<string> {
    return encryptGatewayCredential({
      authSecret: this.credentialSecretKey,
      projectId,
      credentialId: credentialId,
      secret: JSON.stringify({ apiKey: apiKey.trim() }),
    });
  }

  private async maskedSecretsByCredentialId(
    credentials: readonly GatewayProviderCredentialRecord[],
  ): Promise<Map<string, string | null>> {
    const entries = await Promise.all(
      credentials.map(
        async (credential): Promise<[string, string | null]> => [
          credential.id,
          await this.maskedSecret(credential),
        ],
      ),
    );
    return new Map(entries);
  }

  private async maskedSecret(credential: GatewayProviderCredentialRecord): Promise<string | null> {
    if (!credential.encryptedSecret.trim()) return null;
    try {
      const secretText = await decryptGatewayCredential({
        authSecret: this.credentialSecretKey,
        projectId: credential.projectId,
        credentialId: credential.id,
        encryptedSecret: credential.encryptedSecret,
      });
      const apiKey = readCredentialApiKey(secretText);
      return apiKey ? maskGatewayCredentialSecret(apiKey) : null;
    } catch {
      // An unreadable secret must not break key management; the row falls back to a generic label.
      return null;
    }
  }
}

export function createDrizzleGatewayProviderKeyManagementStore({
  db,
  credentialSecretKey,
  now,
}: DrizzleGatewayProviderKeyManagementStoreOptions): GatewayProviderKeyManagementStore {
  return new DrizzleGatewayProviderKeyManagementStore(db, credentialSecretKey, now);
}

export function createDrizzleGatewayCapabilityMatrixResolver({
  db,
  manifests,
}: DrizzleGatewayCapabilityMatrixResolverOptions): GatewayCapabilityMatrixResolver {
  const store = new DrizzleGatewayProviderKeyStore(db);
  return async ({ requestContext, includeDisabled = true, nowMs }) => {
    const keys = await store.list({
      organizationId: requestContext.organizationId,
      projectId: requestContext.projectId,
      includeDisabled,
    });
    return buildGatewayCapabilityMatrix({
      ...(manifests ? { manifests } : {}),
      keys,
      ...(nowMs !== undefined ? { nowMs } : {}),
    });
  };
}

function keyIdentity(organizationId: string, projectId: string, keyId: string) {
  return and(
    eq(gatewayProviderKeys.id, keyId),
    eq(gatewayProviderKeys.orgId, organizationId),
    eq(gatewayProviderKeys.projectId, projectId),
    isNull(gatewayProviderKeys.deletedAt),
  );
}

function credentialIdentity(
  organizationId: string,
  projectId: string,
  keyId: string,
  credentialId: string,
) {
  return and(
    eq(gatewayProviderCredentials.id, credentialId),
    eq(gatewayProviderCredentials.orgId, organizationId),
    eq(gatewayProviderCredentials.projectId, projectId),
    eq(gatewayProviderCredentials.keyId, keyId),
    isNull(gatewayProviderCredentials.deletedAt),
  );
}

function keyCredentialPredicates(input: ListGatewayProviderKeysInput) {
  const predicates = [
    eq(gatewayProviderCredentials.orgId, input.organizationId),
    eq(gatewayProviderCredentials.projectId, input.projectId),
    isNull(gatewayProviderCredentials.deletedAt),
  ];
  if (!input.includeDisabled) predicates.push(eq(gatewayProviderCredentials.enabled, true));
  return predicates;
}

function nullableString(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function readCredentialApiKey(secretText: string): string | null {
  try {
    const payload: unknown = JSON.parse(secretText);
    if (!payload || typeof payload !== 'object') return null;
    const apiKey = (payload as { apiKey?: unknown }).apiKey;
    return typeof apiKey === 'string' && apiKey.trim() ? apiKey : null;
  } catch {
    return null;
  }
}

function normalizeModel(model: string): string {
  return model.trim().toLowerCase();
}
