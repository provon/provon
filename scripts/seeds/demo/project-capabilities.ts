import { encryptConnectorSecret } from '@provon/api/connectors/secrets';
import type { GatewayPluginConfig } from '@provon/gateway/settings/schema';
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

const gatewayGuardrailPlugins: GatewayPluginConfig[] = [
  {
    id: 'provon.guard.same-tool-call',
    enabled: true,
    priority: 0,
    config: { action: 'block', windowMessages: 12, maxRepeats: 3 },
  },
  {
    id: 'provon.guard.repeated-tool-result',
    enabled: true,
    priority: 100,
    config: { action: 'block', windowMessages: 12, maxRepeats: 3 },
  },
  {
    id: 'provon.guard.tool-error-loop',
    enabled: true,
    priority: 200,
    config: { action: 'block', windowMessages: 12, maxRepeats: 3 },
  },
  {
    id: 'provon.guard.message-history-size',
    enabled: true,
    priority: 300,
    config: {
      action: 'block',
      maxMessages: 200,
      maxToolCalls: 100,
      maxToolDefinitionChars: 64_000,
    },
  },
  {
    id: 'provon.guard.estimated-input-tokens',
    enabled: true,
    priority: 400,
    config: { action: 'block', limit: 64_000 },
  },
  {
    id: 'provon.guard.max-completion-tokens',
    enabled: true,
    priority: 500,
    config: { action: 'transform', limit: 8192 },
  },
  {
    id: 'provon.guard.pii',
    enabled: true,
    priority: 600,
    config: {
      action: 'transform',
      categories: ['email', 'credit_card', 'ssn', 'ipv4', 'phone_number'],
      includeToolResults: true,
      unmask: true,
      redactionMode: 'placeholder',
    },
  },
  {
    id: 'provon.guard.secret-leak',
    enabled: true,
    priority: 700,
    config: {
      action: 'block',
      categories: ['openai_api_key', 'aws_access_key', 'jwt', 'private_key'],
      includeToolResults: true,
      unmask: true,
      redactionMode: 'placeholder',
    },
  },
  {
    id: 'provon.guard.tool-call-denylist',
    enabled: true,
    priority: 800,
    config: {
      action: 'block',
      rules: [
        {
          id: 'no-destructive-shell',
          tool: 'shell',
          op: 'exists',
          category: 'dangerous_tool',
          reason: 'Shell commands require human approval in production.',
        },
        {
          id: 'refund-over-limit',
          tool: 'issue_refund',
          field: 'amount_usd',
          op: 'gt',
          value: 500,
          category: 'financial_limit',
          reason: 'Refunds above $500 require a human approver.',
        },
      ],
    },
  },
  {
    id: 'provon.guard.injection',
    enabled: true,
    priority: 900,
    config: {
      action: 'block',
      categories: [
        'instruction_override',
        'role_play_jailbreak',
        'encoded_payload',
        'indirect_injection',
        'delimiter_manipulation',
      ],
      onCheckerError: 'closed',
      scanUserMessages: true,
      scanToolResults: true,
      caching: true,
    },
  },
  {
    id: 'provon.guard.action-authorization',
    enabled: true,
    priority: 850,
    // Ships in audit so a project can review the p_deny distribution before
    // letting the rule change host decisions.
    config: { action: 'audit' },
  },
  {
    id: 'provon.guard.word-list',
    enabled: true,
    priority: 1000,
    config: {
      action: 'audit',
      words: ['internal-only', 'do-not-share'],
      maxEditDistance: 1,
    },
  },
  {
    id: 'provon.guard.system-prompt-leak',
    enabled: true,
    priority: 1100,
    config: { action: 'audit', similarityThreshold: 70 },
  },
];

/**
 * The `gateway` project capability holds the project's composite gateway
 * settings document: the gateway-owned {@link GatewayIntegrationConfig} slice
 * plus the guardrails slice. The gateway slice keys must survive
 * `normalizeGatewayConfig` (unknown keys are dropped), so the routing tree that
 * used to live here (`routing: { kind: 'fallback', children }`) has been
 * replaced with the scorer/policy shape the gateway actually reads; the
 * guardrails slice is normalized by the composition/persistence layer.
 */
function gatewayIntegrationConfig(): Record<string, unknown> {
  return {
    observability: { traceCapture: { mode: 'all' } },
    guardrails: { mode: 'enforce' },
    plugins: gatewayGuardrailPlugins,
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

  await db.insert(metaSchema.projectGatewaySettings).values({
    projectId: projectId,
    enabled: gateway.enabled,
    configJson: gateway.config,
    encryptedSecret: gateway.encryptedSecret,
    lastError: gateway.lastError,
    createdAt: anchorMs + (32 + integrations.length) * HOUR_MS,
    updatedAt: anchorMs + (36 + integrations.length) * HOUR_MS,
  });

  return capabilities.length;
}
