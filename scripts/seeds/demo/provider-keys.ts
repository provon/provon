import { encryptGatewayCredential } from '@provon/gateway/providers/credential-secrets';
import { metaSchema, type MetaDb } from '@provon/meta-store/db/meta-db';
import type { GatewayCircuitBreakerPolicy } from '@provon/gateway/attempt/circuit-breaker';
import type { GatewayFallbackPolicy } from '@provon/gateway/attempt/fallback-policy';
import type { GatewayRetryPolicy } from '@provon/gateway/attempt/retry-policy';
import type {
  GatewayProviderEndpoint,
  GatewayProviderFeature,
} from '@provon/gateway/providers/types';
import { HOUR_MS, type GatewayProviderKeysSeedResult } from './seed-data.js';

import { fnv1a64BigInt } from 'fnv1a-64';

/**
 * Deterministic derived ids for demo seeds. Each id is a fixed four-letter
 * business prefix plus a 13-character base36 FNV-1a 64 digest from the
 * `fnv1a-64` package. The part list is JSON-encoded before hashing so part
 * boundaries stay unforgeable and the same input always reproduces the id.
 * This stays next to the responsible seed file rather than becoming a shared
 * seed toolkit or a wrapper exposed to production packages.
 */
function seedHashId(prefix: string, parts: readonly string[]): string {
  const digest = fnv1a64BigInt(JSON.stringify(parts)).toString(36).padStart(13, '0');
  return `${prefix}${digest}`;
}
import { seedModelPricingProfileIds } from './model-pricing.js';

interface SeedProviderCredential {
  id: string;
  label: string;
  apiKey: string;
  additionalApiKeys?: string[];
  headers?: Record<string, string>;
  enabled?: boolean;
  priority?: number;
}

interface SeedKeyModelBinding {
  id: string;
  gatewayModelId: string;
  upstreamModelId?: string;
  normalizedGatewayModelId?: string;
  normalizedUpstreamModelId?: string;
  endpointTypes: GatewayProviderEndpoint[];
  features?: GatewayProviderFeature[];
  metadata?: Record<string, unknown>;
  source?: 'manual' | 'upstream_sync' | 'preset_manifest';
  enabled?: boolean;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  pricingProfileId?: string | null;
  lastSyncedAt?: number | null;
}

interface SeedProviderKey {
  id: string;
  provider: string;
  displayName: string;
  enabled?: boolean;
  baseUrl?: string | null;
  authType?: 'byok';
  priority: number;
  timeoutMs?: number | null;
  fallbackPolicy?: GatewayFallbackPolicy | null;
  retryPolicy?: GatewayRetryPolicy | null;
  circuitBreakerPolicy?: GatewayCircuitBreakerPolicy | null;
  headerOverrides?: Record<string, string>;
  credentials: SeedProviderCredential[];
  modelBindings: SeedKeyModelBinding[];
}

const CHAT_AND_RESPONSES: GatewayProviderEndpoint[] = ['chat-completions', 'responses'];
const OPENAI_CORE_ENDPOINTS: GatewayProviderEndpoint[] = [...CHAT_AND_RESPONSES, 'embeddings'];
const OPENAI_MULTIMODAL_MODEL_FEATURES: GatewayProviderFeature[] = [
  'streaming',
  'tool-calling',
  'parallel-tool-calls',
  'json-mode',
  'structured-outputs',
  'vision-input',
  'prompt-caching',
  'cache-read',
  'cache-write',
  'usage-metadata',
];
const OPENAI_COMPATIBLE_TEXT_MODEL_FEATURES: GatewayProviderFeature[] = [
  'streaming',
  'tool-calling',
  'json-mode',
  'structured-outputs',
  'usage-metadata',
];
const ANTHROPIC_MODEL_FEATURES: GatewayProviderFeature[] = [
  'streaming',
  'tool-calling',
  'vision-input',
  'prompt-caching',
  'cache-read',
  'cache-write',
  'usage-metadata',
  'native-passthrough',
];

export async function seedGatewayProviderKeys(
  db: MetaDb,
  organizationId: string,
  projectId: string,
  anchorMs: number,
  credentialSecretKey: string,
): Promise<GatewayProviderKeysSeedResult> {
  const keys = buildSeedKeys(projectId, anchorMs);
  const keyRows = keys.map((key, index) => keyRow(organizationId, projectId, anchorMs, key, index));
  const credentialRows = [];
  const bindingRows = [];

  for (const [keyIndex, key] of keys.entries()) {
    for (const [credentialIndex, credential] of key.credentials.entries()) {
      credentialRows.push(
        await credentialRow({
          organizationId,
          projectId,
          anchorMs,
          credentialSecretKey,
          key,
          keyIndex,
          credential,
          credentialIndex,
        }),
      );
    }

    for (const [bindingIndex, binding] of key.modelBindings.entries()) {
      bindingRows.push(
        bindingRow(organizationId, projectId, anchorMs, key, keyIndex, binding, bindingIndex),
      );
    }
  }

  await db.insert(metaSchema.gatewayProviderKeys).values(keyRows);
  await db.insert(metaSchema.gatewayProviderCredentials).values(credentialRows);
  await db.insert(metaSchema.gatewayProviderKeyModelBindings).values(bindingRows);

  return {
    keys: keyRows.length,
    credentials: credentialRows.length,
    modelBindings: bindingRows.length,
  };
}

function buildSeedKeys(projectId: string, anchorMs: number): SeedProviderKey[] {
  const keyId = (scenario: string) => seedHashId('gwky', [projectId, scenario]);
  const credentialId = (scenario: string) => seedHashId('gwcr', [projectId, scenario]);
  const bindingId = (scenario: string) => seedHashId('gwmb', [projectId, scenario]);
  const pricingProfileIds = seedModelPricingProfileIds(projectId);

  return [
    {
      id: keyId('openai-primary'),
      provider: 'openai',
      displayName: 'OpenAI primary pool',
      priority: 0,
      timeoutMs: 30_000,
      fallbackPolicy: {
        enabled: true,
        statusRanges: [{ from: 500, to: 599 }],
        statusCodes: [429],
        networkErrors: true,
      },
      retryPolicy: {
        enabled: true,
        maxRetries: 1,
        statusCodes: [429],
        networkErrors: false,
        followRetryAfter: true,
        maxRetryAfterMs: 2_000,
        baseDelayMs: 200,
        maxDelayMs: 1_500,
      },
      circuitBreakerPolicy: {
        enabled: true,
        failureThreshold: 3,
        statusRanges: [{ from: 500, to: 599 }],
        networkErrors: true,
        openStateDurationMs: 30_000,
      },
      headerOverrides: { 'x-provon-provider-key': 'provon-openai-primary' },
      credentials: [
        {
          id: credentialId('openai-primary-a'),
          label: 'Primary key A',
          apiKey: 'sk-proj-provon-demo-a7F3k9Zp2Qx8Vb1Nc5Md0HgT6Yu4Iw2',
          additionalApiKeys: ['sk-proj-provon-demo-b3R8Yw6Tv1Kp7Zn0Qe5Xc2Wa9Ds4Fg6'],
          priority: 0,
        },
        {
          id: credentialId('openai-primary-secondary'),
          label: 'Primary key secondary',
          apiKey: 'sk-proj-provon-demo-secondaryL0j8Hf3Gd6Sa2Pq9Rw5Et',
          priority: 10,
        },
      ],
      modelBindings: [
        modelBinding(bindingId('openai-gpt-6-2-sol'), 'gpt-6.2-sol', OPENAI_CORE_ENDPOINTS, {
          features: OPENAI_MULTIMODAL_MODEL_FEATURES,
          contextWindow: 1_047_576,
          maxOutputTokens: 32_768,
          pricingProfileId: pricingProfileIds.openaiGpt62Sol,
          lastSyncedAt: anchorMs + 36 * HOUR_MS,
        }),
        modelBinding(bindingId('openai-gpt-6-2-astra'), 'gpt-6.2-astra', CHAT_AND_RESPONSES, {
          features: OPENAI_MULTIMODAL_MODEL_FEATURES,
          contextWindow: 1_047_576,
          maxOutputTokens: 32_768,
          pricingProfileId: pricingProfileIds.openaiGpt62Astra,
          lastSyncedAt: anchorMs + 36 * HOUR_MS,
        }),
      ],
    },
    {
      id: keyId('openai-backup'),
      provider: 'openai',
      displayName: 'OpenAI backup pool',
      baseUrl: 'https://api.openai.com/v1',
      priority: 50,
      timeoutMs: 35_000,
      fallbackPolicy: {
        enabled: true,
        statusCodes: [408, 409, 429],
        networkErrors: true,
      },
      credentials: [
        {
          id: credentialId('openai-backup'),
          label: 'Backup key',
          apiKey: 'sk-proj-provon-backup-k4Mh7Tn2Vb9Xc1Qz6Yp0Dw8Fe3Gu5Ir',
          priority: 0,
        },
      ],
      modelBindings: [
        modelBinding(bindingId('openai-backup-gpt-6-2-sol'), 'gpt-6.2-sol', CHAT_AND_RESPONSES, {
          features: OPENAI_MULTIMODAL_MODEL_FEATURES,
          contextWindow: 1_047_576,
          maxOutputTokens: 32_768,
          source: 'manual',
          pricingProfileId: pricingProfileIds.openaiGpt62Sol,
        }),
      ],
    },
    {
      id: keyId('anthropic-primary'),
      provider: 'anthropic',
      displayName: 'Anthropic primary pool',
      priority: 10,
      timeoutMs: 45_000,
      fallbackPolicy: {
        enabled: true,
        statusCodes: [429, 529],
        networkErrors: true,
      },
      credentials: [
        {
          id: credentialId('anthropic-primary'),
          label: 'Anthropic primary key',
          apiKey: 'sk-ant-api03-demo-provon-7Qx2Vb9Nc4Md1KgT6Yu8Iw3Fp0Za5Eh',
          priority: 0,
        },
      ],
      modelBindings: [
        modelBinding(bindingId('anthropic-opus'), 'claude-opus-5.5', CHAT_AND_RESPONSES, {
          features: ANTHROPIC_MODEL_FEATURES,
          contextWindow: 200_000,
          maxOutputTokens: 8_192,
          pricingProfileId: pricingProfileIds.anthropicClaudeOpus,
          lastSyncedAt: anchorMs + 36 * HOUR_MS + 30_000,
        }),
        modelBinding(bindingId('anthropic-sonnet'), 'claude-sonnet-5.5', CHAT_AND_RESPONSES, {
          features: ANTHROPIC_MODEL_FEATURES,
          contextWindow: 200_000,
          maxOutputTokens: 8_192,
          pricingProfileId: pricingProfileIds.anthropicClaudeSonnet,
          lastSyncedAt: anchorMs + 36 * HOUR_MS + 30_000,
        }),
      ],
    },
    {
      id: keyId('openrouter-fallback'),
      provider: 'openrouter',
      displayName: 'OpenRouter fallback',
      baseUrl: 'https://openrouter.ai/api/v1',
      priority: 100,
      timeoutMs: 50_000,
      headerOverrides: {
        'HTTP-Referer': 'https://provon.dev',
        'X-Title': 'Provon Workbench',
      },
      credentials: [
        {
          id: credentialId('openrouter-fallback'),
          label: 'OpenRouter fallback key',
          apiKey: 'sk-or-v1-demo-provon-3c2Wa9Ds4Fg6Hb8Jn0Kl2Mp7Qr4St1Uv',
          headers: { 'x-provon-provider-key': 'openrouter' },
          priority: 0,
        },
      ],
      modelBindings: [
        modelBinding(bindingId('openrouter-gpt-6-2-sol'), 'gpt-6.2-sol', OPENAI_CORE_ENDPOINTS, {
          upstreamModelId: 'openai/gpt-6.2-sol',
          features: OPENAI_MULTIMODAL_MODEL_FEATURES,
          source: 'preset_manifest',
          contextWindow: 1_047_576,
          maxOutputTokens: 32_768,
        }),
        modelBinding(bindingId('openrouter-claude-opus'), 'claude-opus-5.5', CHAT_AND_RESPONSES, {
          upstreamModelId: 'anthropic/claude-opus-5.5',
          features: [...OPENAI_COMPATIBLE_TEXT_MODEL_FEATURES, 'vision-input'],
          source: 'preset_manifest',
          contextWindow: 200_000,
          maxOutputTokens: 8_192,
        }),
      ],
    },
    {
      id: keyId('gemini-primary'),
      provider: 'gemini',
      displayName: 'Gemini primary',
      priority: 20,
      timeoutMs: 40_000,
      fallbackPolicy: {
        enabled: true,
        statusCodes: [429, 503],
        networkErrors: true,
      },
      credentials: [
        {
          id: credentialId('gemini-primary'),
          label: 'Gemini API key',
          apiKey: 'AIzaSyDemoProvonNorthstarGeminiKey7Qx2Vb9Nc4Md1KgT6Y',
          priority: 0,
        },
      ],
      modelBindings: [
        modelBinding(bindingId('gemini-4-carbon'), 'gemini-4-carbon', CHAT_AND_RESPONSES, {
          features: [...OPENAI_COMPATIBLE_TEXT_MODEL_FEATURES, 'vision-input'],
          contextWindow: 1_000_000,
          maxOutputTokens: 65_536,
          source: 'preset_manifest',
          lastSyncedAt: anchorMs + 36 * HOUR_MS,
        }),
        modelBinding(bindingId('gemini-4-argon'), 'gemini-4-argon', CHAT_AND_RESPONSES, {
          features: [...OPENAI_COMPATIBLE_TEXT_MODEL_FEATURES, 'vision-input'],
          contextWindow: 1_000_000,
          maxOutputTokens: 65_536,
          source: 'preset_manifest',
          lastSyncedAt: anchorMs + 36 * HOUR_MS,
        }),
      ],
    },
    {
      id: keyId('liquid-decisions'),
      provider: 'liquid',
      displayName: 'Liquid decision models',
      priority: 0,
      timeoutMs: 20_000,
      credentials: [
        {
          id: credentialId('liquid-decisions'),
          label: 'Liquid demo key',
          apiKey: 'liquid_demo_4Qz8Vn2Kp6Rw1Tb9Mc3Xd7Fh5Jg0Ls',
          priority: 0,
        },
      ],
      modelBindings: [
        modelBinding(bindingId('liquid-d1-2'), 'liquid/d1.2', ['decisions'], {
          features: [],
          source: 'preset_manifest',
          lastSyncedAt: anchorMs + 36 * HOUR_MS,
        }),
        modelBinding(bindingId('liquid-d1-2-ultra'), 'liquid/d1.2-ultra', ['decisions'], {
          features: [],
          source: 'preset_manifest',
          lastSyncedAt: anchorMs + 36 * HOUR_MS,
        }),
      ],
    },
    {
      id: keyId('fastino-decisions'),
      provider: 'fastino',
      displayName: 'Fastino decision models',
      priority: 10,
      timeoutMs: 20_000,
      credentials: [
        {
          id: credentialId('fastino-decisions'),
          label: 'Fastino demo key',
          apiKey: 'fastino_demo_8Mw3Tz6Qp1Rn4Vb9Kc2Xd5Fh7Jg0Ls',
          priority: 0,
        },
      ],
      modelBindings: [
        modelBinding(bindingId('fastino-glide'), 'fastino/glide', ['decisions'], {
          features: [],
          source: 'preset_manifest',
          lastSyncedAt: anchorMs + 36 * HOUR_MS,
        }),
      ],
    },
    {
      id: keyId('typesafe-decisions'),
      provider: 'typesafe',
      displayName: 'Typesafe decision models',
      priority: 20,
      timeoutMs: 20_000,
      credentials: [
        {
          id: credentialId('typesafe-decisions'),
          label: 'Typesafe demo key',
          apiKey: 'typesafe_demo_2Hn7Kd4Qs9Vb1Mw6Rp3Xc8Fz5Jg0Lt',
          priority: 0,
        },
      ],
      modelBindings: [
        modelBinding(bindingId('typesafe-jev'), 'typesafe/jev-latest', ['decisions'], {
          features: [],
          source: 'preset_manifest',
          lastSyncedAt: anchorMs + 36 * HOUR_MS,
        }),
      ],
    },
  ];
}

function keyRow(
  organizationId: string,
  projectId: string,
  anchorMs: number,
  key: SeedProviderKey,
  index: number,
): typeof metaSchema.gatewayProviderKeys.$inferInsert {
  const createdAt = anchorMs + (36 + index) * HOUR_MS;
  const updatedAt = createdAt + 60_000;
  return {
    id: key.id,
    orgId: organizationId,
    projectId: projectId,
    provider: key.provider,
    driverId: key.provider,
    providerKind: 'preset',
    displayName: key.displayName,
    enabled: key.enabled ?? true,
    baseUrl: key.baseUrl ?? null,
    authType: key.authType ?? 'byok',
    priority: key.priority,
    timeoutMs: key.timeoutMs ?? null,
    fallbackPolicyJson: key.fallbackPolicy ?? null,
    retryPolicyJson: key.retryPolicy ?? null,
    circuitBreakerPolicyJson: key.circuitBreakerPolicy ?? null,
    headerOverridesJson: key.headerOverrides ?? {},
    createdAt,
    updatedAt,
    deletedAt: null,
  };
}

async function credentialRow(input: {
  organizationId: string;
  projectId: string;
  anchorMs: number;
  credentialSecretKey: string;
  key: SeedProviderKey;
  keyIndex: number;
  credential: SeedProviderCredential;
  credentialIndex: number;
}): Promise<typeof metaSchema.gatewayProviderCredentials.$inferInsert> {
  const createdAt = input.anchorMs + (36 + input.keyIndex) * HOUR_MS + input.credentialIndex;
  const secret = {
    apiKey: input.credential.apiKey,
    ...(input.credential.additionalApiKeys
      ? { additionalApiKeys: input.credential.additionalApiKeys }
      : {}),
    ...(input.credential.headers ? { headers: input.credential.headers } : {}),
  };
  const encryptedSecret = await encryptGatewayCredential({
    authSecret: input.credentialSecretKey,
    projectId: input.projectId,
    credentialId: input.credential.id,
    secret: seedJson(secret),
  });

  return {
    id: input.credential.id,
    orgId: input.organizationId,
    projectId: input.projectId,
    keyId: input.key.id,
    label: input.credential.label,
    encryptedSecret,
    enabled: input.credential.enabled ?? true,
    priority: input.credential.priority ?? 0,
    createdAt,
    updatedAt: createdAt + 60_000,
    deletedAt: null,
  };
}

function bindingRow(
  organizationId: string,
  projectId: string,
  anchorMs: number,
  key: SeedProviderKey,
  keyIndex: number,
  binding: SeedKeyModelBinding,
  bindingIndex: number,
): typeof metaSchema.gatewayProviderKeyModelBindings.$inferInsert {
  const createdAt = anchorMs + (36 + keyIndex) * HOUR_MS + bindingIndex;
  const upstreamModelId = binding.upstreamModelId ?? binding.gatewayModelId;
  return {
    id: binding.id,
    orgId: organizationId,
    projectId: projectId,
    keyId: key.id,
    gatewayModelId: binding.gatewayModelId,
    normalizedGatewayModelId:
      binding.normalizedGatewayModelId ?? normalizeModel(binding.gatewayModelId),
    upstreamModelId,
    normalizedUpstreamModelId: binding.normalizedUpstreamModelId ?? normalizeModel(upstreamModelId),
    endpointTypesJson: binding.endpointTypes,
    featuresJson: binding.features ?? [],
    metadataJson: binding.metadata ?? {},
    source: binding.source ?? 'manual',
    enabled: binding.enabled ?? true,
    contextWindow: binding.contextWindow ?? null,
    maxOutputTokens: binding.maxOutputTokens ?? null,
    pricingProfileId: binding.pricingProfileId ?? null,
    lastSyncedAt: binding.lastSyncedAt ?? null,
    createdAt,
    updatedAt: createdAt + 60_000,
  };
}

function modelBinding(
  id: string,
  gatewayModelId: string,
  endpointTypes: GatewayProviderEndpoint[],
  overrides: Partial<SeedKeyModelBinding> = {},
): SeedKeyModelBinding {
  return {
    id,
    gatewayModelId,
    endpointTypes,
    ...overrides,
  };
}

function normalizeModel(model: string): string {
  return model.trim().toLowerCase();
}

function seedJson(value: unknown): string {
  return JSON.stringify(value);
}
