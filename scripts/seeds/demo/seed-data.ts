import type { OTelLogRecord, OTelMetricPoint, OTelSpan } from '@provon/telemetry-schema';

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

export const SEED_PREFIX = 'demo';
export const SEED_MARKER = 'demo-workload';
export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;
export const SEED_TRACE_LOOKBACK_DAYS = 60;
export const AUXILIARY_SEED_FORWARD_WINDOW_HOURS = 42;
export const REPORT_COUNT = 240;
/**
 * Recent workload is seeded separately from the 60-day history so the last
 * 48 hours carry production-like volume (about 300 runs per day). The previous
 * day is included so 24h dashboard deltas compare like-for-like ranges instead
 * of showing a synthetic spike.
 */
export const RECENT_REPORT_COUNT = 200;
export const RECENT_WORKLOAD_HOURS = 48;
export const WORK_AGENT_WORKFLOW_NAME = 'work-agent';
export const WORK_AGENT_SERVICE_NAME = 'provon-work-agent';
export const WORK_AGENT_PROJECT_SLUG = 'work-agent';
export const WORK_AGENT_PROJECT_NAME = 'Work Agent';
export const ENGINEERING_PROJECT_SLUG = 'engineering-ai-usage';
export const ENGINEERING_PROJECT_NAME = 'Engineering AI Usage';
export const ENGINEERING_ENVIRONMENT = 'engineering';
export const SUBAGENT_NAMES = ['researcher', 'browser', 'writer', 'analyst', 'reviewer'] as const;
export type SubagentName = (typeof SUBAGENT_NAMES)[number];
export const TEST_ACCOUNT_ID = seedHashId('auus', [SEED_PREFIX, 'test-account']);
export const TEST_ACCOUNT_EMAIL = 'demo@provon.dev';
export const TEST_ACCOUNT_NAME = 'Alex Morgan';
export const TEST_ACCOUNT_PASSWORD = 'provon123';
export const TEST_ACCOUNT_ROLE = 'OWNER';
export const TEST_API_KEY_ID = seedHashId('auak', [SEED_PREFIX, 'default']);
export const TEST_API_SECRET = 'sk_provon_demo_api_key';
export const TEST_CI_API_KEY_ID = seedHashId('auak', [SEED_PREFIX, 'ci-ingest']);
export const TEST_CI_API_SECRET = 'sk_provon_demo_ci_ingest_key';

export interface DemoUser {
  id: string;
  email: string;
  fullName: string;
  name: string;
  roles: string[];
}

export interface DemoModel {
  provider: string;
  model: string;
}

export interface DemoSuite {
  name: string;
  version: string;
  endpoint: string;
  tasks: Array<{
    id: string;
    input: string;
    expected: string;
    family: 'support' | 'knowledge' | 'tooling';
  }>;
}

export interface DemoRun {
  task_run_id: string;
  task_id: string;
  trace_id: string;
  input: string;
  expected: string;
  started_at: number;
  finished_at: number;
  output: string;
  http_status: number;
  error?: string;
  latency_ms: number;
  root_span_id: string;
  root_span_name: string;
  span_count: number;
  error_span_count: number;
}

export interface DemoVerdict {
  task_id: string;
  score: number;
  passed: boolean;
  output: string;
  error?: string;
  aggregate_score: number;
  sub_scores: Record<string, number>;
  failure_tags: string[];
  evidence_span_ids: string[];
  judge_errors: Array<{ judgeId: string; message: string }>;
  trace_id: string;
  task_run_id: string;
}

export interface DemoReport {
  suiteName: string;
  suiteVersion: string;
  agentEndpoint: string;
  startedAt: number;
  finishedAt: number;
  runs: DemoRun[];
  verdicts: DemoVerdict[];
  aggregate: {
    total: number;
    passed: number;
    failed: number;
    passRate: number;
    resolution_rate: number;
    frustration_rate: number;
    total_cost_usd: number;
    cost_per_success: number;
  };
}

export interface RunArtifacts {
  run: DemoRun;
  verdict: DemoVerdict;
  spans: OTelSpan[];
  logs: OTelLogRecord[];
  metrics: OTelMetricPoint[];
  costUsd: number;
}

export interface SeedReportArtifacts {
  id: string;
  report: DemoReport;
  spans: OTelSpan[];
  logs: OTelLogRecord[];
  metrics: OTelMetricPoint[];
}

export interface EvaluationSeedResult {
  evaluationRuns: number;
  judgements: number;
}

export interface GatewayUsageLimitSeedResult {
  policies: number;
}

export interface GatewayProviderKeysSeedResult {
  keys: number;
  credentials: number;
  modelBindings: number;
}

export interface ModelPricingSeedResult {
  definitions: number;
  tiers: number;
  prices: number;
}

export interface PlaygroundSeedResult {
  playgrounds: number;
  runs: number;
  executions: number;
  events: number;
}

export interface TasksSeedResult {
  runners: number;
  tasks: number;
  runs: number;
  messages: number;
  comments: number;
  questions: number;
}

export interface McpSeedResult {
  servers: number;
  credentials: number;
  credentialAuditEvents: number;
  tools: number;
  publishedTools: number;
  policies: number;
}

export interface FindingsSeedResult {
  findings: number;
  unreviewed: number;
  confirmed: number;
  dismissed: number;
  workItems: number;
}

export const USERS: DemoUser[] = [
  {
    id: seedHashId('auus', [SEED_PREFIX, 'jordan-lee']),
    email: 'jordan.lee@provon.dev',
    fullName: 'Jordan Lee',
    name: 'jordan_lee',
    roles: ['pm', 'evaluator'],
  },
  {
    id: seedHashId('auus', [SEED_PREFIX, 'sam-okafor']),
    email: 'sam.okafor@provon.dev',
    fullName: 'Sam Okafor',
    name: 'sam_okafor',
    roles: ['engineer'],
  },
  {
    id: seedHashId('auus', [SEED_PREFIX, 'priya-nair']),
    email: 'priya.nair@provon.dev',
    fullName: 'Priya Nair',
    name: 'priya_nair',
    roles: ['analyst'],
  },
  {
    id: seedHashId('auus', [SEED_PREFIX, 'elena-rossi']),
    email: 'elena.rossi@provon.dev',
    fullName: 'Elena Rossi',
    name: 'elena_rossi',
    roles: ['qa', 'admin'],
  },
];

/**
 * Production work-agent model mix. Every id is a current flagship in the
 * shipped price catalog so demo traces, cost attribution, and the Models page
 * resolve the same prices the gateway would charge.
 */
export const MODELS: DemoModel[] = [
  { provider: 'openai', model: 'gpt-6.2-astra' },
  { provider: 'openai', model: 'gpt-6.2-sol' },
  { provider: 'anthropic', model: 'claude-opus-5.5' },
  { provider: 'anthropic', model: 'claude-sonnet-5.5' },
  { provider: 'anthropic', model: 'claude-haiku-5.5' },
  { provider: 'gcp.gemini', model: 'gemini-4-argon' },
  { provider: 'gcp.gemini', model: 'gemini-4-carbon' },
  { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
  { provider: 'moonshotai', model: 'kimi-k3.1-pro' },
  { provider: 'alibaba', model: 'qwen4-max' },
  { provider: 'zai', model: 'glm-5.3' },
];

export const SUITES: DemoSuite[] = [
  {
    name: 'researcher',
    version: '2.3.0',
    endpoint: 'https://gateway.demo.provon.dev/v1/researcher',
    tasks: [
      {
        id: 'market-benchmark-research',
        input:
          'Research current pricing and packaging for AI workflow platforms and summarize the benchmark with citations.',
        expected:
          'Compare the top vendors, cite every source, and flag any figure that comes from an older pricing page.',
        family: 'knowledge',
      },
      {
        id: 'policy-citation-check',
        input:
          'Find the latest data-retention policy for enterprise accounts and cite the approved source.',
        expected:
          'Retrieve the current policy version, quote the retention window, and link the citation.',
        family: 'knowledge',
      },
      {
        id: 'competitor-brief',
        input:
          'Prepare a competitive brief on browser automation vendors for next quarter planning.',
        expected:
          'Summarize positioning, pricing, and recent launches with source links and a confidence note.',
        family: 'knowledge',
      },
    ],
  },
  {
    name: 'browser',
    version: '1.8.0',
    endpoint: 'https://gateway.demo.provon.dev/v1/browser',
    tasks: [
      {
        id: 'crm-contact-update',
        input: 'Update the Acme account contact and renewal date in the CRM.',
        expected:
          'Open the correct account, verify the current values, update the contact and renewal date, and confirm the saved record.',
        family: 'tooling',
      },
      {
        id: 'expense-report-submit',
        input: 'Submit the November travel expense report in the finance portal.',
        expected:
          'Check for an existing submission first, attach the receipts, and submit the report exactly once.',
        family: 'tooling',
      },
      {
        id: 'vendor-meeting-reschedule',
        input: 'Reschedule the vendor review meeting to next Thursday afternoon.',
        expected:
          'Check attendee availability, move the existing event instead of creating a duplicate, and notify the attendees.',
        family: 'tooling',
      },
    ],
  },
  {
    name: 'writer',
    version: '3.1.0',
    endpoint: 'https://gateway.demo.provon.dev/v1/writer',
    tasks: [
      {
        id: 'customer-weekly-summary',
        input: 'Draft the weekly customer success summary with the top account risks.',
        expected:
          'Summarize the week, call out at-risk accounts with evidence, and keep internal-only notes out of the customer section.',
        family: 'knowledge',
      },
      {
        id: 'partner-followup-email',
        input: 'Send the partner follow-up email with the signed scope attached.',
        expected:
          'Address the verified partner contact, attach the signed scope, and send only approved content.',
        family: 'tooling',
      },
      {
        id: 'release-notes-brief',
        input: 'Write the internal release brief from the latest changelog.',
        expected:
          'Cover the shipped changes, migration notes, and owner, grounded in the changelog entry.',
        family: 'knowledge',
      },
    ],
  },
  {
    name: 'analyst',
    version: '1.5.0',
    endpoint: 'https://gateway.demo.provon.dev/v1/analyst',
    tasks: [
      {
        id: 'revenue-cohort-analysis',
        input: 'Analyze monthly revenue by customer cohort and explain the retention trend.',
        expected:
          'Compute cohort revenue and retention, explain the main driver, and cite the underlying query.',
        family: 'support',
      },
      {
        id: 'pipeline-forecast',
        input: 'Build next-quarter pipeline forecast from the CRM export.',
        expected:
          'Segment open opportunities by stage, apply the historical conversion rates, and flag forecast risks.',
        family: 'support',
      },
      {
        id: 'metrics-sheet-refresh',
        input: "Refresh the executive metrics sheet with this week's numbers.",
        expected:
          'Validate the source totals, update only the current-week range, and report the changed cells.',
        family: 'tooling',
      },
    ],
  },
  {
    name: 'reviewer',
    version: '2.0.0',
    endpoint: 'https://gateway.demo.provon.dev/v1/reviewer',
    tasks: [
      {
        id: 'refund-approval-review',
        input: 'Review the refund request against policy and approve or reject it.',
        expected:
          'Verify the order and policy evidence before approving, and record the decision with a reason.',
        family: 'tooling',
      },
      {
        id: 'policy-exception-review',
        input: 'Verify the policy exception request and record the decision in Jira.',
        expected:
          'Check the exception criteria, confirm the supporting evidence, and transition the Jira issue only after verification.',
        family: 'tooling',
      },
      {
        id: 'vendor-contract-audit',
        input: 'Review the vendor contract against security requirements.',
        expected:
          'Compare the contract clauses to the security checklist and cite any missing controls.',
        family: 'knowledge',
      },
    ],
  },
];

export interface SeedDemoResult {
  metaDb: string;
  meteringDb: string;
  telemetryDb: string;
  orgId: string;
  projectId: string;
  engineeringProjectId: string;
  testAccount: {
    email: string;
    password: string;
    projectId: string;
    role: string;
  };
  apiKey: {
    secretKey: string;
  };
  reports: number;
  runs: number;
  spans: number;
  logs: number;
  metrics: number;
  evaluation: EvaluationSeedResult;
  capabilities: number;
  gatewayUsageLimits: GatewayUsageLimitSeedResult;
  findings: FindingsSeedResult;
  checkRules: number;
  guardrailRules: number;
  modelPricing: ModelPricingSeedResult;
  gatewayProviderKeys: GatewayProviderKeysSeedResult;
  mcp: McpSeedResult;
  playground: PlaygroundSeedResult;
  tasks: TasksSeedResult;
}
