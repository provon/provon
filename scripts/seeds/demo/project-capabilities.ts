import { encryptConnectorSecret } from '@provon/api/connectors/secrets';
import { metaSchema, type MetaDb } from '@provon/meta-store/db/meta-db';
import { HOUR_MS, SEED_PREFIX } from './seed-data.js';

type ProjectCapabilityStatus = 'not_configured' | 'configured' | 'error';

interface SeedProjectCapability {
  kind: string;
  enabled: boolean;
  status: ProjectCapabilityStatus;
  config: Record<string, unknown>;
  encryptedSecret: string | null;
  lastSyncAt: number;
  lastError: string | null;
}

/**
 * The `gateway` project capability holds only the gateway-owned settings slice
 * in `organization_gateway_settings.config_json`. Guardrail enforcement rules live
 * in the unified `rules` table and are seeded by `seedGuardrailRules`.
 *
 * The gateway slice keys must survive `normalizeGatewayConfig` (unknown keys
 * are dropped), so the routing tree uses the scorer/policy shape the gateway
 * actually reads.
 */
function gatewayIntegrationConfig(): Record<string, unknown> {
  return {
    observability: { traceCapture: { mode: 'all' } },
    providers: [
      {
        provider: 'openai',
        enabled: true,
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
        loadBalance: {
          enabled: true,
          strategy: 'round-robin',
        },
      },
      {
        provider: 'anthropic',
        enabled: true,
        timeoutMs: 45_000,
        fallbackPolicy: {
          enabled: true,
          statusCodes: [429, 529],
          networkErrors: true,
        },
      },
      {
        provider: 'openrouter',
        enabled: true,
        baseUrl: 'https://openrouter.ai/api/v1',
        headers: {
          'HTTP-Referer': 'https://provon.dev',
          'X-Title': 'Provon Workbench',
        },
      },
    ],
    routingPolicy: {
      filters: { health: { excludeUnavailable: true } },
      scorer: { strategy: 'balanced' },
      tieBreaker: 'round-robin',
    },
    modelPolicies: [
      {
        id: 'gpt-6-2-sol',
        modelPattern: 'gpt-6.2-sol',
        primary: { provider: 'openai' },
        fallbacks: [{ provider: 'openrouter' }],
      },
      {
        id: 'claude-sonnet',
        modelPattern: 'claude-*',
        primary: { provider: 'anthropic' },
      },
    ],
  };
}

/**
 * Seal a demo-only integration credential the same way the API does. The plaintext
 * is a clearly non-functional placeholder; the sealed blob round-trips with the
 * real project-integrations secret protocol instead of a fake `demo:encrypted:...`
 * string that would crash decryption if the integration were exercised.
 */
async function sealDemoIntegrationSecret(input: {
  credentialSecretKey: string;
  projectId: string;
  kind: string;
}): Promise<string> {
  return encryptConnectorSecret({
    authSecret: input.credentialSecretKey,
    projectId: input.projectId,
    kind: input.kind,
    secret: JSON.stringify({ token: `${SEED_PREFIX}-${input.kind}-demo-token` }),
  });
}

export async function seedProjectCapabilities(
  db: MetaDb,
  organizationId: string,
  projectId: string,
  anchorMs: number,
  credentialSecretKey: string,
): Promise<number> {
  const seal = (kind: string) =>
    sealDemoIntegrationSecret({ credentialSecretKey, projectId, kind });

  const capabilities: SeedProjectCapability[] = [
    {
      kind: 'github',
      enabled: true,
      status: 'configured',
      config: {
        accountName: 'provon',
        defaultOwner: 'provon',
        defaultRepo: 'provon',
      },
      encryptedSecret: await seal('github'),
      lastSyncAt: anchorMs + 35 * HOUR_MS + 10_000,
      lastError: null,
    },
    {
      kind: 'gitlab',
      enabled: true,
      status: 'configured',
      config: {
        instanceUrl: 'https://gitlab.com',
        accountName: 'provon',
        defaultNamespace: 'provon',
        defaultProject: 'provon',
      },
      encryptedSecret: await seal('gitlab'),
      lastSyncAt: anchorMs + 35 * HOUR_MS + 20_000,
      lastError: null,
    },
    {
      kind: 'linear',
      enabled: true,
      status: 'error',
      config: {
        workspaceName: 'Provon',
        defaultTeamId: 'Platform',
        defaultProjectId: '',
      },
      encryptedSecret: await seal('linear'),
      lastSyncAt: anchorMs + 35 * HOUR_MS + 30_000,
      lastError: 'linear credential expired',
    },
    {
      kind: 'jira',
      enabled: true,
      status: 'configured',
      config: {
        siteUrl: 'https://provon.atlassian.net',
        defaultProjectKey: 'PROV',
        defaultIssueType: 'Bug',
      },
      encryptedSecret: await seal('jira'),
      lastSyncAt: anchorMs + 35 * HOUR_MS + 40_000,
      lastError: null,
    },
    {
      kind: 'huggingface',
      enabled: true,
      status: 'configured',
      config: { accountName: 'provon', defaultRepo: 'demo-qwen-cited-answer-v1' },
      encryptedSecret: await seal('huggingface'),
      lastSyncAt: anchorMs + 35 * HOUR_MS + 50_000,
      lastError: null,
    },
    {
      kind: 'gateway',
      enabled: true,
      status: 'configured',
      config: gatewayIntegrationConfig(),
      encryptedSecret: null,
      lastSyncAt: anchorMs + 35 * HOUR_MS + 60_000,
      lastError: null,
    },
  ];

  const gateway = capabilities.find((item) => item.kind === 'gateway');
  if (!gateway) throw new Error('demo seed requires a gateway capability entry');
  const integrations = capabilities.filter((item) => item.kind !== 'gateway');

  await db.insert(metaSchema.projectConnectors).values(
    integrations.map((item, index) => ({
      projectId: projectId,
      kind: item.kind as never,
      enabled: item.enabled,
      status: item.status,
      configJson: item.config,
      encryptedSecret: item.encryptedSecret,
      lastSyncAt: item.lastSyncAt,
      lastError: item.lastError,
      createdAt: anchorMs + (32 + index) * HOUR_MS,
      updatedAt: anchorMs + (36 + index) * HOUR_MS,
    })),
  );

  await db.insert(metaSchema.organizationGatewaySettings).values({
    orgId: organizationId,
    enabled: gateway.enabled,
    configJson: gateway.config,
    encryptedSecret: gateway.encryptedSecret,
    lastError: gateway.lastError,
    createdAt: anchorMs + (32 + integrations.length) * HOUR_MS,
    updatedAt: anchorMs + (36 + integrations.length) * HOUR_MS,
  });

  return capabilities.length;
}
