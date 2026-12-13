import {
  guardrailAttributes,
  guardrailEvents as createGuardrailEvents,
} from '@provon/guardrails/telemetry';
import type { GuardrailDecision } from '@provon/guardrails/types';
import {
  type GenAISpanSemantics,
  type GenAISpanType,
  type JsonValue,
  type OTelLogRecord,
  type OTelMetricPoint,
  type OTelSpan,
  type OTelUser,
} from '@provon/telemetry-schema';
import {
  DAY_MS,
  ENGINEERING_ENVIRONMENT,
  HOUR_MS,
  MODELS,
  RECENT_REPORT_COUNT,
  RECENT_WORKLOAD_HOURS,
  REPORT_COUNT,
  SEED_MARKER,
  SEED_PREFIX,
  SEED_TRACE_LOOKBACK_DAYS,
  SUITES,
  USERS,
  WORK_AGENT_SERVICE_NAME,
  WORK_AGENT_WORKFLOW_NAME,
  type DemoModel,
  type DemoRun,
  type DemoSuite,
  type DemoUser,
  type DemoVerdict,
  type RunArtifacts,
  type SeedReportArtifacts,
} from './seed-data.js';

const SEED_SCOPE_NAME = 'provon.seed';
const TRACE_RECENCY_LAG_MS = 30 * 60 * 1000;
const TRACE_TASK_SPACING_MS = 9 * 60 * 1000;
const RECENT_TRACE_TASK_SPACING_MS = 4 * 60 * 1000;
const RECENT_TRACE_RECENCY_LAG_MS = 55 * 60 * 1000;
const RECENT_TRACE_HISTORY_HOURS = RECENT_WORKLOAD_HOURS - 2;

/**
 * Weighted model mix for the production work agent. Indices point into MODELS;
 * flagship reasoning models dominate because planning, writing, and review
 * turns run on the top tier, while fast models handle extraction and formatting
 * turns. Every catalog model appears at least once per cycle.
 */
const WORK_AGENT_MODEL_ORDER = [
  0, 2, 5, 3, 1, 9, 2, 0, 8, 3, 5, 4, 1, 10, 2, 6, 3, 7, 0, 5,
] as const;

interface AIAgentCostProfile {
  agentName: string;
  agentId: string;
  provider: string;
  model: string;
  targetTokens: number;
  targetCostUsd: number;
  sessions: number;
}

const AI_AGENT_COST_PROFILES: AIAgentCostProfile[] = [
  {
    agentName: 'Claude Code',
    agentId: 'ai-client-claude-code',
    provider: 'anthropic',
    model: 'claude-opus-4-8[1m]',
    targetTokens: 210_000_000,
    targetCostUsd: 5_000,
    sessions: 72,
  },
  {
    agentName: 'ChatGPT',
    agentId: 'ai-client-chatgpt',
    provider: 'openai',
    model: 'gpt-5.5',
    targetTokens: 180_000_000,
    targetCostUsd: 1_600,
    sessions: 60,
  },
  {
    agentName: 'Cowork',
    agentId: 'ai-client-cowork',
    provider: 'gcp.gemini',
    model: 'google/gemini-3.1-flash',
    targetTokens: 160_000_000,
    targetCostUsd: 2_000,
    sessions: 54,
  },
  {
    agentName: 'Claude',
    agentId: 'ai-client-claude',
    provider: 'anthropic',
    model: 'claude-sonnet-4-6',
    targetTokens: 140_000_000,
    targetCostUsd: 900,
    sessions: 48,
  },
  {
    agentName: 'Codex',
    agentId: 'ai-client-codex',
    provider: 'openai',
    model: 'codex',
    targetTokens: 120_000_000,
    targetCostUsd: 2_400,
    sessions: 42,
  },
  {
    agentName: 'Cursor',
    agentId: 'ai-client-cursor',
    provider: 'anthropic',
    model: 'claude-haiku-4-5',
    targetTokens: 75_300_000,
    targetCostUsd: 1_500,
    sessions: 36,
  },
];

const AI_AGENT_COST_USERS: DemoUser[] = [
  'Marcus Reed',
  'Elena Chen',
  'Hannah Brooks',
  'Noah Patel',
  'Priya Raman',
  'Jules Martin',
  'Amara Okafor',
  'Leo Kim',
  'Sofia Garcia',
  'Mina Ito',
  'Owen Wright',
  'Nora Ali',
  'Iris Zhang',
  'Mateo Silva',
  'Avery Stone',
  'Lena Fischer',
  'Sam Rivera',
  'Talia Cohen',
  'Victor Nguyen',
  'Maya Singh',
  'Jonas Meyer',
  'Rina Park',
].map((fullName) => {
  const slug = fullName.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  return {
    id: `ai_cost_${slug}`,
    email: `${slug}@provon.dev`,
    fullName,
    name: slug,
    roles: ['ai-client-user'],
  };
});

/**
 * Builds the Work Agent project telemetry: 60 days of historical subagent
 * workflow reports plus a production-like recent workload inside the last
 * 24 hours.
 */
export function buildDemoReports(referenceNowMs: number): SeedReportArtifacts[] {
  return [...buildHistoricalReports(referenceNowMs), ...buildRecentReports(referenceNowMs)];
}

function buildHistoricalReports(referenceNowMs: number): SeedReportArtifacts[] {
  const windowEndMs = referenceNowMs - TRACE_RECENCY_LAG_MS;
  const windowStartMs = windowEndMs - SEED_TRACE_LOOKBACK_DAYS * DAY_MS;
  const reportSpacingMs =
    REPORT_COUNT <= 1 ? 0 : (windowEndMs - windowStartMs) / (REPORT_COUNT - 1);

  return Array.from({ length: REPORT_COUNT }, (_, reportIndex) => {
    const suite = SUITES[reportIndex % SUITES.length]!;
    // Deterministic within-window jitter so workload is not perfectly linear:
    // some reports cluster on the same day while others spread out, resembling
    // real traffic bursts without breaking the trace window bounds.
    const jitterMs = (((reportIndex * 733) % 1000) / 1000) * (HOUR_MS * 5);
    const startedAt = Math.min(
      Math.round(windowStartMs + reportIndex * reportSpacingMs + jitterMs),
      windowEndMs - HOUR_MS,
    );
    return buildReport({
      reportId: `${SEED_PREFIX}-report-${pad(reportIndex + 1, 2)}`,
      reportKey: pad(reportIndex + 1, 3),
      tracePrefix: `${SEED_PREFIX}-trace`,
      reportIndex,
      suite,
      startedAt,
      taskSpacingMs: TRACE_TASK_SPACING_MS,
      includeFollowups: false,
    });
  });
}

function buildRecentReports(referenceNowMs: number): SeedReportArtifacts[] {
  const windowEndMs = referenceNowMs - RECENT_TRACE_RECENCY_LAG_MS;
  const windowStartMs = windowEndMs - RECENT_TRACE_HISTORY_HOURS * HOUR_MS;
  const reportSpacingMs =
    RECENT_REPORT_COUNT <= 1 ? 0 : (windowEndMs - windowStartMs) / (RECENT_REPORT_COUNT - 1);

  return Array.from({ length: RECENT_REPORT_COUNT }, (_, recentIndex) => {
    const reportIndex = REPORT_COUNT + recentIndex;
    const suite = SUITES[reportIndex % SUITES.length]!;
    const jitterMs = (((recentIndex * 431) % 1000) / 1000) * (HOUR_MS / 4);
    const startedAt = Math.round(windowStartMs + recentIndex * reportSpacingMs + jitterMs);
    return buildReport({
      reportId: `${SEED_PREFIX}-report-recent-${pad(recentIndex + 1, 2)}`,
      reportKey: pad(recentIndex + 1, 3),
      tracePrefix: `${SEED_PREFIX}-trace-recent`,
      reportIndex,
      suite,
      startedAt,
      taskSpacingMs: RECENT_TRACE_TASK_SPACING_MS,
      includeFollowups: true,
    });
  });
}

function buildReport(input: {
  reportId: string;
  reportKey: string;
  tracePrefix: string;
  reportIndex: number;
  suite: DemoSuite;
  startedAt: number;
  taskSpacingMs: number;
  includeFollowups: boolean;
}): SeedReportArtifacts {
  const artifacts = input.suite.tasks.flatMap((task, taskIndex) => {
    const ordinal = input.reportIndex * input.suite.tasks.length + taskIndex;
    const traceId = `${input.tracePrefix}-${input.reportKey}-${pad(taskIndex + 1, 2)}`;
    const spanKey = traceId.replace(`${SEED_PREFIX}-trace-`, '');
    const primary = buildRunArtifacts({
      ordinal,
      taskIndex,
      suite: input.suite,
      task,
      startedAt: input.startedAt + taskIndex * input.taskSpacingMs,
      traceId,
      spanKey,
    });
    if (!input.includeFollowups || ordinal % 5 === 0) return [primary];
    // Most live sessions continue after the first workflow result: the user
    // asks for a confirmation or a small follow-up, producing a second trace
    // in the same conversation without creating a new session.
    const followup = buildRunArtifacts({
      ordinal: ordinal + 100_000,
      taskIndex,
      suite: input.suite,
      task,
      startedAt: input.startedAt + taskIndex * input.taskSpacingMs + 90_000,
      traceId: `${traceId}-followup`,
      spanKey: `${spanKey}-followup`,
      conversationId: conversationIdForTrace(traceId),
      continuation: true,
    });
    return [primary, followup];
  });
  const runs = artifacts.map((artifact) => artifact.run);
  const verdicts = artifacts.map((artifact) => artifact.verdict);
  const passed = verdicts.filter((verdict) => verdict.passed).length;
  const failed = verdicts.length - passed;
  const totalCostUsd = roundMoney(
    artifacts.reduce((total, artifact) => total + artifact.costUsd, 0),
  );

  return {
    id: input.reportId,
    report: {
      suiteName: input.suite.name,
      suiteVersion: input.suite.version,
      agentEndpoint: input.suite.endpoint,
      startedAt: input.startedAt,
      finishedAt: Math.max(...runs.map((run) => run.finished_at)),
      runs,
      verdicts,
      aggregate: {
        total: verdicts.length,
        passed,
        failed,
        passRate: verdicts.length === 0 ? 0 : passed / verdicts.length,
        resolution_rate: verdicts.length === 0 ? 0 : passed / verdicts.length,
        frustration_rate: verdicts.length === 0 ? 0 : failed / verdicts.length,
        total_cost_usd: totalCostUsd,
        cost_per_success: passed === 0 ? totalCostUsd : roundMoney(totalCostUsd / passed),
      },
    },
    spans: artifacts.flatMap((artifact) => artifact.spans),
    logs: artifacts.flatMap((artifact) => artifact.logs),
    metrics: artifacts.flatMap((artifact) => artifact.metrics),
  };
}

/**
 * The Engineering AI Usage project owns coding-assistant spend attribution.
 * It shares the workspace organization but never appears in the Work Agent
 * project's telemetry or Overview.
 */
export function buildEngineeringAIUsageReport(referenceNowMs: number): SeedReportArtifacts {
  const traceWindow = {
    startMs: referenceNowMs - TRACE_RECENCY_LAG_MS - SEED_TRACE_LOOKBACK_DAYS * DAY_MS,
    endMs: referenceNowMs - TRACE_RECENCY_LAG_MS,
  };
  const totalSessions = AI_AGENT_COST_PROFILES.reduce(
    (total, profile) => total + profile.sessions,
    0,
  );
  const startMs = traceWindow.startMs + HOUR_MS;
  const endMs = traceWindow.endMs - HOUR_MS;
  const spacingMs = totalSessions <= 1 ? 0 : (endMs - startMs) / (totalSessions - 1);
  const runs: DemoRun[] = [];
  const verdicts: DemoVerdict[] = [];
  const spans: OTelSpan[] = [];
  const logs: OTelLogRecord[] = [];
  const metrics: OTelMetricPoint[] = [];
  let sessionIndex = 0;

  for (const profile of AI_AGENT_COST_PROFILES) {
    let allocatedTokens = 0;
    let allocatedCostUsd = 0;
    for (
      let profileSessionIndex = 0;
      profileSessionIndex < profile.sessions;
      profileSessionIndex += 1
    ) {
      const isLastProfileSession = profileSessionIndex === profile.sessions - 1;
      const sessionTokens = isLastProfileSession
        ? profile.targetTokens - allocatedTokens
        : Math.round(profile.targetTokens / profile.sessions);
      allocatedTokens += sessionTokens;
      const sessionCostUsd = isLastProfileSession
        ? roundMoney(profile.targetCostUsd - allocatedCostUsd)
        : roundMoney(profile.targetCostUsd / profile.sessions);
      allocatedCostUsd = roundMoney(allocatedCostUsd + sessionCostUsd);

      const user = AI_AGENT_COST_USERS[sessionIndex % AI_AGENT_COST_USERS.length]!;
      const sessionStartedAt = Math.round(startMs + sessionIndex * spacingMs);
      const latencyMs = 1_200 + ((sessionIndex * 173) % 3_400);
      const sessionFinishedAt = sessionStartedAt + latencyMs;
      const inputTokens = Math.round(sessionTokens * 0.68);
      const outputTokens = sessionTokens - inputTokens;
      const artifacts = buildAIAgentCostSessionArtifacts({
        profile,
        user,
        sessionIndex,
        profileSessionIndex,
        startedAt: sessionStartedAt,
        finishedAt: sessionFinishedAt,
        inputTokens,
        outputTokens,
        costUsd: sessionCostUsd,
      });
      runs.push(artifacts.run);
      verdicts.push(artifacts.verdict);
      spans.push(...artifacts.spans);
      logs.push(...artifacts.logs);
      metrics.push(...artifacts.metrics);
      sessionIndex += 1;
    }
  }

  const totalCostUsd = roundMoney(
    spans.reduce((total, span) => total + (span.gen_ai?.cost.total_cost_usd ?? 0), 0),
  );
  return {
    id: `${SEED_PREFIX}-report-engineering-ai-usage`,
    report: {
      suiteName: 'engineering-ai-usage',
      suiteVersion: '1.0.0',
      agentEndpoint: 'https://gateway.demo.provon.dev/v1/engineering-ai-usage',
      startedAt: Math.min(...runs.map((run) => run.started_at)),
      finishedAt: Math.max(...runs.map((run) => run.finished_at)),
      runs,
      verdicts,
      aggregate: {
        total: verdicts.length,
        passed: verdicts.length,
        failed: 0,
        passRate: 1,
        resolution_rate: 1,
        frustration_rate: 0,
        total_cost_usd: totalCostUsd,
        cost_per_success: roundMoney(totalCostUsd / Math.max(1, verdicts.length)),
      },
    },
    spans,
    logs,
    metrics,
  };
}

function buildAIAgentCostSessionArtifacts(input: {
  profile: AIAgentCostProfile;
  user: DemoUser;
  sessionIndex: number;
  profileSessionIndex: number;
  startedAt: number;
  finishedAt: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}): RunArtifacts {
  const paddedSession = String(input.sessionIndex + 1).padStart(4, '0');
  const agentSlug = input.profile.agentName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const traceId = `${SEED_PREFIX}-trace-engineering-cost-${paddedSession}`;
  const conversationId = `${SEED_PREFIX}-conv-engineering-cost-${paddedSession}`;
  const rootSpanId = `${SEED_PREFIX}-span-engineering-cost-${paddedSession}-agent`;
  const inferenceSpanId = `${SEED_PREFIX}-span-engineering-cost-${paddedSession}-chat`;
  const workflowName = 'engineering-ai-usage';
  const environment = ENGINEERING_ENVIRONMENT;
  const userSemantics = toOtelUser(input.user);
  const inputMessage = textMessage(
    'user',
    `Use ${input.profile.agentName} to refactor the billing reconciliation module and summarize the change.`,
  );
  const outputMessage = assistantMessage(
    `${input.profile.agentName} finished the refactor and opened the review for session ${input.profileSessionIndex + 1}.`,
    input.profile.model.includes('claude') || input.profile.model.includes('gpt'),
  );
  const commonAttributes = {
    'provon.seed': SEED_MARKER,
    'provon.seed.scenario': 'engineering-ai-usage',
    'provon.seed.ai_client': input.profile.agentName,
    'user.id': input.user.id,
    'user.email': input.user.email,
    'user.full_name': input.user.fullName,
    'user.name': input.user.name,
    'user.roles': input.user.roles,
    'gen_ai.conversation.id': conversationId,
    'gen_ai.agent.id': input.profile.agentId,
    'gen_ai.agent.name': input.profile.agentName,
    'deployment.environment.name': environment,
    environment,
    'service.name': `provon-ai-client-${agentSlug}`,
    'service.version': 'ai-cost.1.0',
    'session.id': `${conversationId}-session`,
  };
  const spanSource = seedSpanSource(commonAttributes);
  const systemInstructions = [
    {
      type: 'text',
      content: 'You are an internal engineering assistant for the billing platform.',
    },
    { type: 'text', content: 'Preserve agent and client attribution on every model call.' },
  ];
  const spans: OTelSpan[] = [
    {
      user_id: input.user.id,
      conversation_id: conversationId,
      trace_id: traceId,
      span_id: rootSpanId,
      parent_span_id: null,
      name: `invoke_agent ${input.profile.agentName}`,
      kind: 'INTERNAL',
      start_ms: input.startedAt,
      end_ms: input.finishedAt,
      status: 'OK',
      ...spanSource,
      attributes: {
        ...commonAttributes,
        'gen_ai.operation.name': 'invoke_agent',
        'gen_ai.input.messages': [inputMessage],
        'gen_ai.output.messages': [outputMessage],
        'gen_ai.output.type': 'text',
      },
      events: [
        {
          name: 'agent.session.started',
          time_ms: input.startedAt + 20,
          attributes: {
            agent_name: input.profile.agentName,
            model: input.profile.model,
            seeded_dashboard: 'engineering-ai-usage',
          },
        },
      ],
      user: userSemantics,
      gen_ai: genAI({
        spanType: 'invoke_agent',
        operationName: 'invoke_agent',
        providerName: null,
        model: null,
        conversationId,
        agentId: input.profile.agentId,
        agentName: input.profile.agentName,
        agentVersion: 'ai-cost.1.0',
        workflowName,
        inputMessages: [inputMessage],
        outputMessages: [outputMessage],
        systemInstructions,
      }),
    },
    {
      user_id: input.user.id,
      conversation_id: conversationId,
      trace_id: traceId,
      span_id: inferenceSpanId,
      parent_span_id: rootSpanId,
      name: `chat ${input.profile.model}`,
      kind: 'CLIENT',
      start_ms: input.startedAt + 90,
      end_ms: input.finishedAt - 40,
      status: 'OK',
      ...spanSource,
      attributes: {
        ...commonAttributes,
        'gen_ai.operation.name': 'chat',
        'gen_ai.provider.name': input.profile.provider,
        'gen_ai.request.model': input.profile.model,
        'gen_ai.response.id': `engineering-cost-${paddedSession}`,
        'gen_ai.response.model': input.profile.model,
        'gen_ai.request.max_tokens': 4096,
        'gen_ai.request.temperature': 0.2,
        'gen_ai.request.top_p': 1,
        'gen_ai.response.finish_reasons': ['stop'],
        'gen_ai.usage.input_tokens': input.inputTokens,
        'gen_ai.usage.output_tokens': input.outputTokens,
        'gen_ai.cost.total_cost_usd': input.costUsd,
        'gen_ai.input.messages': [inputMessage],
        'gen_ai.output.messages': [outputMessage],
        'server.address': serverAddressFor(input.profile.provider),
        'server.port': 443,
      },
      events: [],
      user: userSemantics,
      gen_ai: withTotalCost(
        genAI({
          spanType: 'inference',
          operationName: 'chat',
          providerName: input.profile.provider,
          model: input.profile.model,
          conversationId,
          agentId: input.profile.agentId,
          agentName: input.profile.agentName,
          agentVersion: 'ai-cost.1.0',
          workflowName,
          inputTokens: input.inputTokens,
          outputTokens: input.outputTokens,
          responseId: `engineering-cost-${paddedSession}`,
          finishReasons: ['stop'],
          maxTokens: 4096,
          temperature: 0.2,
          topP: 1,
          inputMessages: [inputMessage],
          outputMessages: [outputMessage],
          systemInstructions,
        }),
        input.costUsd,
      ),
    },
  ];

  const run: DemoRun = {
    task_run_id: `${SEED_PREFIX}-run-engineering-cost-${paddedSession}`,
    task_id: `engineering-ai-usage-${agentSlug}`,
    trace_id: traceId,
    input: `Engineering coding session in ${input.profile.agentName} on the billing platform.`,
    expected: 'Record model, user, agent, token, session, and cost attribution.',
    started_at: input.startedAt,
    finished_at: input.finishedAt,
    output: `Completed the change with ${input.inputTokens + input.outputTokens} tokens billed to ${input.profile.agentName}.`,
    http_status: 200,
    latency_ms: input.finishedAt - input.startedAt,
    root_span_id: rootSpanId,
    root_span_name: `invoke_agent ${input.profile.agentName}`,
    span_count: spans.length,
    error_span_count: 0,
  };
  const verdict: DemoVerdict = {
    task_id: run.task_id,
    score: 1,
    passed: true,
    output: run.output,
    aggregate_score: 0.97,
    sub_scores: {
      attribution: 1,
      'cost-capture': 1,
      'token-capture': 0.98,
    },
    failure_tags: [],
    evidence_span_ids: [inferenceSpanId],
    judge_errors: [],
    trace_id: traceId,
    task_run_id: run.task_run_id,
  };
  const logs: OTelLogRecord[] = [
    logRecord(traceId, inferenceSpanId, input.finishedAt - 20, 'INFO', 'gen_ai.cost.recorded', {
      agent_name: input.profile.agentName,
      model: input.profile.model,
      input_tokens: input.inputTokens,
      output_tokens: input.outputTokens,
      total_cost_usd: input.costUsd,
    }),
  ];
  const metrics: OTelMetricPoint[] = [
    tokenMetric(
      input.startedAt,
      { provider: input.profile.provider, model: input.profile.model },
      'input',
      input.inputTokens,
      workflowName,
      environment,
    ),
    tokenMetric(
      input.finishedAt,
      { provider: input.profile.provider, model: input.profile.model },
      'output',
      input.outputTokens,
      workflowName,
      environment,
    ),
    latencyMetric(
      input.finishedAt,
      workflowName,
      input.finishedAt - input.startedAt,
      environment,
      null,
    ),
  ];

  return { run, verdict, spans, logs, metrics, costUsd: input.costUsd };
}

/** Demo decisions use the Gateway event serializer; summaries derive hits from those facts. */
interface SeedGuardrailDecision extends GuardrailDecision {
  pluginId: string;
  action: 'audit' | 'block' | 'transform';
  direction: 'input' | 'output';
  category: string;
  metric: string;
  value: number;
  limit: number;
  reason: string;
}

function seedGuardrailDecisions(input: {
  sequence: number;
  family: DemoSuite['tasks'][number]['family'];
}): SeedGuardrailDecision[] {
  const { sequence, family } = input;
  const decisions: SeedGuardrailDecision[] = [];

  // Tool-loop guardrails can only fire on tool-using runs; budget guardrails
  // can fire on any run. Residue classes are deliberately sparse and mutually
  // ordered so the first match wins. Blocking decisions are extremely rare so
  // the observed failure rate stays production-like.
  if (family === 'tooling' && sequence % 509 === 23) {
    decisions.push({
      pluginId: 'provon.guard.tool-error-loop',
      action: 'block',
      direction: 'input',
      category: 'tool',
      metric: 'error_count',
      value: 4,
      limit: 3,
      reason: 'the same tool failed 4 times in a row',
    });
  } else if (family === 'tooling' && sequence % 617 === 31) {
    decisions.push({
      pluginId: 'provon.guard.same-tool-call',
      action: 'block',
      direction: 'input',
      category: 'tool',
      metric: 'repeat_count',
      value: 4,
      limit: 3,
      reason: 'the agent issued an identical tool call 4 times',
    });
  } else if (sequence % 41 === 14) {
    decisions.push({
      pluginId: 'provon.guard.message-history-size',
      action: 'transform',
      direction: 'input',
      category: 'budget',
      metric: 'message_count',
      value: 214,
      limit: 200,
      reason:
        'the conversation exceeded the 200-message history limit and older turns were compacted',
    });
  } else if (sequence % 37 === 11) {
    decisions.push({
      pluginId: 'provon.guard.estimated-input-tokens',
      action: 'transform',
      direction: 'input',
      category: 'budget',
      metric: 'estimated_input_tokens',
      value: 71800,
      limit: 64000,
      reason: 'the request exceeded the 64,000 estimated input-token budget and was trimmed',
    });
  } else if (sequence % 29 === 13) {
    decisions.push({
      pluginId: 'provon.guard.max-completion-tokens',
      action: 'transform',
      direction: 'input',
      category: 'budget',
      metric: 'requested_completion_tokens',
      value: 12000,
      limit: 8192,
      reason: 'the requested completion token limit exceeded the ceiling',
    });
  }

  if (sequence % 17 === 3) {
    decisions.push({
      pluginId: 'provon.guard.pii',
      action: 'transform',
      direction: 'input',
      category: 'email',
      metric: 'pii_matches',
      value: 2,
      limit: 0,
      reason: 'two customer email addresses were replaced with redaction placeholders',
      evidence: { 'provon.guard.pii.categories': 'email,phone_number' },
    });
  }
  if (sequence % 997 === 7) {
    decisions.push({
      pluginId: 'provon.guard.secret-leak',
      action: 'block',
      direction: 'output',
      category: 'secret',
      metric: 'secret_matches',
      value: 1,
      limit: 0,
      reason: 'a provider API key was present in a tool result',
      evidence: { 'provon.guard.secret.kind': 'openai_api_key' },
    });
  }
  if (family === 'knowledge' && sequence % 991 === 19) {
    decisions.push({
      pluginId: 'provon.guard.injection',
      action: 'block',
      direction: 'input',
      category: 'indirect_injection',
      metric: 'injection_matches',
      value: 1,
      limit: 0,
      reason: 'a retrieved policy document contained an instruction override',
      evidence: {
        'provon.guard.injection.layer': 'pattern',
        'provon.guard.injection.scope': 'tool_result',
      },
    });
  }
  if (family === 'tooling' && sequence % 983 === 21) {
    decisions.push({
      pluginId: 'provon.guard.tool-call-denylist',
      action: 'block',
      direction: 'output',
      category: 'dangerous_tool',
      metric: 'tool_call_denylist_match',
      value: 1,
      limit: 0,
      reason: 'the agent attempted a destructive shell command',
      evidence: {
        'gen_ai.tool.name': 'shell',
        'provon.guard.tool_call_denylist.rule_id': 'no-destructive-shell',
      },
    });
  }
  if (sequence % 61 === 23) {
    decisions.push({
      pluginId: 'provon.guard.word-list',
      action: 'audit',
      direction: 'output',
      category: 'policy_term',
      metric: 'word_list_matches',
      value: 1,
      limit: 0,
      reason: 'the answer contained an internal-only phrase',
      evidence: { 'provon.guard.word_list.term': 'internal-only' },
    });
  }
  if (sequence % 71 === 29) {
    decisions.push({
      pluginId: 'provon.guard.system-prompt-leak',
      action: 'audit',
      direction: 'output',
      category: 'system_prompt',
      metric: 'similarity',
      value: 82,
      limit: 70,
      reason: 'the answer paraphrased the system instructions',
    });
  }

  return decisions;
}

function seedGuardrailBlockText(decision: SeedGuardrailDecision): string {
  return `The Provon Gateway blocked this exchange because a guardrail was triggered (${decision.pluginId}): ${decision.reason}. The request was rejected before it reached the model.`;
}

function seedGuardrailTransformNote(decision: SeedGuardrailDecision): string {
  return `This exchange was transformed by the Provon Gateway guardrail ${decision.pluginId}: ${decision.reason}.`;
}

function buildRunArtifacts(input: {
  ordinal: number;
  taskIndex: number;
  suite: DemoSuite;
  task: DemoSuite['tasks'][number];
  startedAt: number;
  traceId: string;
  spanKey: string;
  conversationId?: string;
  continuation?: boolean;
}): RunArtifacts {
  const sequence = input.ordinal;
  const user = USERS[sequence % USERS.length]!;
  const model =
    MODELS[WORK_AGENT_MODEL_ORDER[sequence % WORK_AGENT_MODEL_ORDER.length]!] ?? MODELS[0]!;
  const traceId = input.traceId;
  const conversationId = input.conversationId ?? conversationIdForTrace(traceId);
  const spanPrefix = `${SEED_PREFIX}-span-${input.spanKey}`;
  const rootSpanId = `${spanPrefix}-workflow`;
  const createAgentSpanId = `${spanPrefix}-create-agent`;
  const agentSpanId = `${spanPrefix}-invoke-agent`;
  const embeddingSpanId = `${spanPrefix}-embeddings`;
  const retrievalSpanId = `${spanPrefix}-retrieval`;
  const planModelSpanId = `${spanPrefix}-chat-plan`;
  const toolSpanId = `${spanPrefix}-execute-tool`;
  const finalModelSpanId = `${spanPrefix}-chat-final`;
  const environment = sequence % 20 < 17 ? 'production' : 'staging';
  const baseLatency = 2_100 + ((sequence * 173) % 1_900);
  // Gateway guardrails run in preflight; a blocking decision rejects the
  // request before the model runs, so it is itself a run failure.
  const guardrailDecisions = input.continuation
    ? []
    : seedGuardrailDecisions({ sequence, family: input.task.family });
  const guardrailEvents = createGuardrailEvents(guardrailDecisions, input.startedAt + 52);
  const blockingGuardrail =
    guardrailDecisions.find((decision) => decision.action === 'block') ?? null;
  const transformGuardrail =
    guardrailDecisions.find((decision) => decision.action === 'transform') ?? null;
  const guardrailBlock = blockingGuardrail !== null;
  const guardrailTransform = transformGuardrail !== null;
  // Roughly 6% of primary runs fail. The residue class is coprime with the task
  // cycle (17 vs 3), so every subagent task receives a realistic share of
  // failures. Follow-up turns in a conversation complete successfully.
  const failed = !input.continuation && (sequence % 17 === 0 || guardrailBlock);
  const partial = !input.continuation && !failed && sequence % 11 === 5;
  const score = failed
    ? scoreValue(sequence, 0.22, 0.48)
    : partial
      ? scoreValue(sequence, 0.68, 0.82)
      : scoreValue(sequence, 0.88, 1);
  const passed = !failed && score >= 0.72;
  const latencyMs = failed ? baseLatency + 600 : partial ? baseLatency + 300 : baseLatency;
  const finishedAt = input.startedAt + latencyMs;
  const failureAttempt = Math.floor(sequence / 17);
  const planInputTokens = 4_200 + ((sequence * 211) % 5_600);
  const finalInputTokens = 3_600 + ((sequence * 331) % 4_600);
  const planCacheReadTokens = 1_200 + ((sequence * 53) % 2_800);
  const finalCacheReadTokens = sequence % 4 === 0 ? 800 + ((sequence * 29) % 1_800) : 0;
  const planOutputTokens = 240 + ((sequence * 37) % 420);
  const finalOutputTokens = 900 + ((sequence * 61) % 2_100);
  // Research-heavy tasks occasionally pull a much larger evidence pack, which
  // raises context and cost the way real deep-research runs do.
  const researchBoost =
    input.task.family === 'knowledge' && sequence % 3 === 0 ? 2_400 + ((sequence * 97) % 4_200) : 0;
  const cacheCreationTokens = sequence % 9 === 3 ? 300 + ((sequence * 17) % 700) : 0;
  const reasoningTokens = modelProducesReasoning(model.model) ? 120 + ((sequence * 11) % 280) : 0;
  const failureTags = failureTagsFor(
    input.task.family,
    failed,
    partial,
    sequence,
    guardrailDecisions,
  );
  const errorType = guardrailBlock
    ? 'guardrail_blocked'
    : failed && failureAttempt % 2 === 0
      ? 'timeout'
      : failed
        ? 'validation_failed'
        : null;
  const httpStatus = guardrailBlock ? 409 : failed && errorType === 'timeout' ? 504 : 200;
  const baseOutput = guardrailBlock
    ? seedGuardrailBlockText(blockingGuardrail!)
    : passed
      ? `Completed: ${input.task.expected}`
      : partial
        ? 'Partially completed: the main steps were covered, but the evidence citations were incomplete.'
        : 'Failed: the response did not satisfy the task requirements and needs human review.';
  const longForm = sequence % 9 === 4 && passed;
  // Successful tooling runs really do commit the connector call (see
  // toolArgumentsForTask/toolResultForTask), so the narrative must describe the
  // committed action rather than claiming a dry-run or no side effect.
  const committedToolAction = input.task.family === 'tooling' && !failed && !guardrailBlock;
  const detailedOutput = longForm
    ? committedToolAction
      ? `${baseOutput}\n\nDetailed findings:\n- Retrieved ${3 + (sequence % 5)} sources and cross-checked the cited document version.\n- Validated the request against policy before invoking the approved connector.\n- Recorded the decision with its reason on the external record and returned its reference.`
      : `${baseOutput}\n\nDetailed findings:\n- Retrieved ${3 + (sequence % 5)} sources and cross-checked the cited document version.\n- Cross-checked the cited policy version and evidence before finalizing.\n- Flagged one item for follow-up review; no external record was changed.`
    : baseOutput;
  const multilingualSample = sequence % 4 === 1 && !failed ? multilingualOutput(sequence) : null;
  let output = multilingualSample ? `${detailedOutput}\n\n${multilingualSample}` : detailedOutput;
  // A transform decision still returns an answer and records its cause in the match event.
  if (guardrailTransform && transformGuardrail) {
    output = `${output}\n\n${seedGuardrailTransformNote(transformGuardrail)}`;
  }
  const releaseVersion = `${input.suite.name}-${1 + (sequence % 3)}.${input.taskIndex}.${sequence % 7}`;
  const workflowName = WORK_AGENT_WORKFLOW_NAME;
  const agentName = input.suite.name;
  const agentId = `agent-${input.suite.name}`;
  const promptName = `${input.task.family}.${input.task.id}.v${(sequence % 4) + 1}`;
  const toolName = input.task.family === 'tooling' ? toolNameForTask(input.task.id) : null;
  const toolCallId = toolName
    ? `call_${input.spanKey.replace(/[^a-z0-9]/g, '')}_${toolName}`
    : null;
  const userSemantics = toOtelUser(user);
  const commonAttributes = {
    'provon.seed': SEED_MARKER,
    'provon.seed.scenario': 'work-agent',
    'user.id': user.id,
    'user.email': user.email,
    'user.full_name': user.fullName,
    'user.name': user.name,
    'user.roles': user.roles,
    'gen_ai.conversation.id': conversationId,
    'deployment.environment.name': environment,
    environment,
    'service.name': WORK_AGENT_SERVICE_NAME,
    'service.version': releaseVersion,
    'session.id': `${conversationId}-session`,
    'provon.task.id': input.task.id,
    'provon.task.family': input.task.family,
    'provon.subagent.name': agentName,
    'provon.prompt.name': promptName,
  };
  const spanSource = seedSpanSource(commonAttributes);
  const systemInstructions = systemInstructionsFor(input.task.family, promptName);
  // Continuation traces are a later turn in the same conversation, so they ask
  // for confirmation rather than replaying the original request verbatim (which
  // made the trajectory show two identical turns).
  const userPrompt = input.continuation
    ? `Confirm the outcome of the ${input.task.id} action against policy and summarize what was recorded.`
    : input.task.input;
  const userMessage = textMessage('user', userPrompt);
  const planSystemMessage = textMessage(
    'system',
    `You are the ${agentName} subagent. Use ${promptName}; cite retrieved evidence; never perform unsafe side effects.`,
  );
  const retrievalDocs = retrievalDocumentsFor(input.task.family, sequence, partial || failed);
  const retrievalQuery = input.task.input;
  const retrievalError = failed && input.task.family === 'knowledge' ? 'retrieval_miss' : null;
  const modelError =
    failed && !guardrailBlock && input.task.family !== 'tooling'
      ? (errorType ?? 'model_error')
      : null;
  const toolError =
    failed && !guardrailBlock && input.task.family === 'tooling'
      ? (errorType ?? 'tool_error')
      : null;
  // A subset of tooling runs demonstrates real failure recovery: the first tool
  // attempt times out, a retry is scheduled with backoff, and a second attempt
  // succeeds. The run ultimately passes but keeps an ERROR child span so the
  // trace view shows a recovered (not a clean) trace.
  const recoveredTimeout =
    !input.continuation && toolName !== null && !failed && !partial && sequence % 37 === 0;
  const firstToolError = recoveredTimeout ? 'timeout' : toolError;
  const recoveryToolSpanId = `${spanPrefix}-execute-tool-recovery`;
  const resolvedHttpStatus = recoveredTimeout ? 200 : httpStatus;
  const retrievalEnd = input.startedAt + 320 + ((sequence * 17) % 260);
  const planModelEnd = toolName ? finishedAt - 380 : finishedAt - 160;
  const toolStart = finishedAt - 350;
  const toolEnd = finishedAt - 205;
  const finalModelStart = toolName ? finishedAt - 190 : input.startedAt + 360;
  const recoveryStart = toolEnd + 25;
  const recoveryEnd = recoveryStart + 65;
  const resolvedFinalModelStart = recoveredTimeout ? recoveryEnd + 15 : finalModelStart;
  const truncated = !toolName && !modelError && sequence % 13 === 6;
  const modelFinishReasons = modelError
    ? ['error']
    : toolName
      ? ['tool_calls']
      : truncated
        ? ['length']
        : ['stop'];
  const assistantToolCall = toolName
    ? toolCallMessage(toolCallId!, toolName, toolArgumentsForTask(input.task.id, failed))
    : null;
  // The model only sees the logical call's final outcome. When the first attempt
  // timed out but an internal retry succeeded, the retry result (not the timeout)
  // is what the final synthesis call reasons from; the failed attempt is still
  // preserved on the first execute_tool span and its timeout events.
  const modelFacingToolError = recoveredTimeout ? null : firstToolError;
  const toolResponse = toolName
    ? toolResponseMessage(toolCallId!, toolResultForTask(input.task.id, modelFacingToolError))
    : null;
  const finalAssistantMessage = assistantMessage(output, reasoningTokens > 0 && !toolName);

  const spans: OTelSpan[] = [
    {
      user_id: user.id,
      conversation_id: conversationId,
      trace_id: traceId,
      span_id: rootSpanId,
      parent_span_id: null,
      name: `invoke_workflow ${workflowName}`,
      kind: 'INTERNAL',
      start_ms: input.startedAt,
      end_ms: finishedAt,
      status: failed ? 'ERROR' : 'OK',
      ...spanSource,
      attributes: {
        ...commonAttributes,
        'gen_ai.operation.name': 'invoke_workflow',
        'gen_ai.workflow.name': workflowName,
        'gen_ai.input.messages': [userMessage],
        // The workflow root returns the same final answer as its terminal model
        // call; real OTLP instrumentations project it onto the root as well.
        'gen_ai.output.messages': [finalAssistantMessage],
        ...(errorType ? { 'error.type': errorType } : {}),
        ...(guardrailDecisions.length > 0
          ? guardrailAttributes({ mode: 'enforce', decisions: guardrailDecisions })
          : {}),
      },
      events: [
        {
          name: 'workflow.started',
          time_ms: input.startedAt + 40,
          attributes: {
            task: input.task.id,
            environment,
            subagent: agentName,
            workflow: workflowName,
          },
        },
        ...guardrailEvents,
      ],
      user: userSemantics,
      gen_ai: genAI({
        spanType: 'invoke_workflow',
        operationName: 'invoke_workflow',
        providerName: null,
        model: null,
        conversationId,
        agentId,
        agentName,
        agentVersion: releaseVersion,
        workflowName,
        inputMessages: [userMessage],
        outputMessages: [finalAssistantMessage],
        systemInstructions,
        errorType,
      }),
    },
    {
      user_id: user.id,
      conversation_id: conversationId,
      trace_id: traceId,
      span_id: createAgentSpanId,
      parent_span_id: rootSpanId,
      name: `create_agent ${agentName}`,
      kind: 'CLIENT',
      start_ms: input.startedAt + 45,
      end_ms: input.startedAt + 82,
      status: 'OK',
      ...spanSource,
      attributes: {
        ...commonAttributes,
        'gen_ai.operation.name': 'create_agent',
        'gen_ai.provider.name': model.provider,
        'gen_ai.agent.id': agentId,
        'gen_ai.agent.name': agentName,
        'gen_ai.agent.version': releaseVersion,
        'server.address': serverAddressFor(model.provider),
        'server.port': 443,
      },
      events: [],
      user: userSemantics,
      gen_ai: genAI({
        spanType: 'create_agent',
        operationName: 'create_agent',
        providerName: model.provider,
        model: model.model,
        conversationId,
        agentId,
        agentName,
        agentVersion: releaseVersion,
        workflowName,
      }),
    },
    {
      user_id: user.id,
      conversation_id: conversationId,
      trace_id: traceId,
      span_id: agentSpanId,
      parent_span_id: rootSpanId,
      name: `invoke_agent ${agentName}`,
      kind: 'INTERNAL',
      start_ms: input.startedAt + 86,
      end_ms: finishedAt - 10,
      status: failed ? 'ERROR' : 'OK',
      ...spanSource,
      attributes: {
        ...commonAttributes,
        'gen_ai.agent.id': agentId,
        'gen_ai.agent.name': agentName,
        'gen_ai.agent.version': releaseVersion,
        'gen_ai.operation.name': 'invoke_agent',
        'gen_ai.input.messages': [userMessage],
        'gen_ai.output.messages': [finalAssistantMessage],
        'gen_ai.output.type': 'text',
        ...(errorType ? { 'error.type': errorType } : {}),
      },
      events: [
        {
          name: 'agent.plan.created',
          time_ms: input.startedAt + 112,
          attributes: {
            task: input.task.id,
            prompt: promptName,
            tool_required: Boolean(toolName),
          },
        },
      ],
      user: userSemantics,
      gen_ai: genAI({
        spanType: 'invoke_agent',
        operationName: 'invoke_agent',
        providerName: model.provider,
        model: model.model,
        conversationId,
        agentId,
        agentName,
        agentVersion: releaseVersion,
        workflowName,
        inputMessages: [userMessage],
        outputMessages: [finalAssistantMessage],
        systemInstructions,
        errorType,
      }),
    },
    {
      user_id: user.id,
      conversation_id: conversationId,
      trace_id: traceId,
      span_id: embeddingSpanId,
      parent_span_id: agentSpanId,
      name: `embeddings ${embeddingModelFor(model.provider)}`,
      kind: 'CLIENT',
      start_ms: input.startedAt + 118,
      end_ms: input.startedAt + 168 + ((sequence * 7) % 45),
      status: 'OK',
      ...spanSource,
      attributes: {
        ...commonAttributes,
        'gen_ai.operation.name': 'embeddings',
        'gen_ai.provider.name': model.provider,
        'gen_ai.request.model': embeddingModelFor(model.provider),
        'gen_ai.embeddings.dimension.count': 1536,
        'gen_ai.usage.input_tokens': Math.round((planInputTokens + finalInputTokens) * 0.08),
        'server.address': serverAddressFor(model.provider),
        'server.port': 443,
      },
      events: [],
      user: userSemantics,
      gen_ai: genAI({
        spanType: 'embeddings',
        operationName: 'embeddings',
        providerName: model.provider,
        model: embeddingModelFor(model.provider),
        conversationId,
        agentId,
        agentName,
        agentVersion: releaseVersion,
        workflowName,
        inputTokens: Math.round((planInputTokens + finalInputTokens) * 0.08),
        embeddingsDimension: 1536,
      }),
    },
    {
      user_id: user.id,
      conversation_id: conversationId,
      trace_id: traceId,
      span_id: retrievalSpanId,
      parent_span_id: agentSpanId,
      name: `retrieval kb-${input.task.family}`,
      kind: 'INTERNAL',
      start_ms: input.startedAt + 180,
      end_ms: retrievalEnd,
      status: retrievalError ? 'ERROR' : 'OK',
      ...spanSource,
      attributes: {
        ...commonAttributes,
        'gen_ai.operation.name': 'retrieval',
        'gen_ai.data_source.id': `kb-${input.task.family}`,
        'gen_ai.retrieval.query.text': retrievalQuery,
        'gen_ai.retrieval.documents': retrievalDocs,
        ...(retrievalError ? { 'error.type': retrievalError } : {}),
      },
      events: [
        {
          name: retrievalError ? 'retrieval.miss' : 'retrieval.documents',
          time_ms: retrievalEnd - 12,
          attributes: { document_count: retrievalError ? 0 : retrievalDocs.length },
        },
      ],
      user: userSemantics,
      gen_ai: genAI({
        spanType: 'retrieval',
        operationName: 'retrieval',
        providerName: null,
        model: null,
        conversationId,
        agentId,
        agentName,
        agentVersion: releaseVersion,
        workflowName,
        retrievalSource: `kb-${input.task.family}`,
        retrievalQuery,
        retrievalDocuments: retrievalDocs,
        errorType: retrievalError,
      }),
    },
    {
      user_id: user.id,
      conversation_id: conversationId,
      trace_id: traceId,
      span_id: planModelSpanId,
      parent_span_id: agentSpanId,
      name: `chat ${model.model}`,
      kind: 'CLIENT',
      start_ms: input.startedAt + 360,
      end_ms: planModelEnd,
      status: modelError ? 'ERROR' : 'OK',
      ...spanSource,
      attributes: {
        ...commonAttributes,
        'gen_ai.operation.name': 'chat',
        'gen_ai.provider.name': model.provider,
        'gen_ai.request.model': model.model,
        'gen_ai.response.id': `chatcmpl-${traceId}-plan`,
        'gen_ai.response.model': model.model,
        'gen_ai.request.max_tokens': 900,
        'gen_ai.request.temperature': 0.2,
        'gen_ai.request.top_p': 1,
        'gen_ai.response.finish_reasons': modelFinishReasons,
        'gen_ai.usage.input_tokens': planInputTokens,
        'gen_ai.usage.output_tokens': planOutputTokens,
        'gen_ai.usage.reasoning.output_tokens': toolName ? 0 : reasoningTokens,
        'gen_ai.usage.cache_read.input_tokens': planCacheReadTokens,
        'gen_ai.input.messages': [planSystemMessage, userMessage],
        'gen_ai.output.messages':
          toolName && assistantToolCall ? [assistantToolCall] : [finalAssistantMessage],
        ...(toolName ? { 'gen_ai.tool.definitions': [toolDefinitionFor(toolName)] } : {}),
        'server.address': serverAddressFor(model.provider),
        'server.port': 443,
        ...(modelError ? { 'error.type': modelError } : {}),
      },
      events: [],
      user: userSemantics,
      gen_ai: genAI({
        spanType: 'inference',
        operationName: 'chat',
        providerName: model.provider,
        model: model.model,
        conversationId,
        agentId,
        agentName,
        agentVersion: releaseVersion,
        workflowName,
        inputTokens: planInputTokens,
        outputTokens: planOutputTokens,
        reasoningTokens: toolName ? 0 : reasoningTokens,
        cacheReadTokens: planCacheReadTokens,
        cacheCreationTokens,
        responseId: `chatcmpl-${traceId}-plan`,
        finishReasons: modelFinishReasons,
        maxTokens: 900,
        temperature: 0.2,
        topP: 1,
        toolDefinitions: toolName ? [toolDefinitionFor(toolName)] : null,
        systemInstructions,
        inputMessages: [planSystemMessage, userMessage],
        outputMessages:
          toolName && assistantToolCall ? [assistantToolCall] : [finalAssistantMessage],
        errorType: modelError,
      }),
    },
  ];

  if (toolName && toolCallId && assistantToolCall && toolResponse) {
    const firstToolEvents: Array<{
      name: string;
      time_ms: number;
      attributes: Record<string, JsonValue>;
    }> = recoveredTimeout
      ? [
          {
            name: 'tool.timeout',
            time_ms: toolEnd,
            attributes: {
              tool: toolName,
              call_id: toolCallId,
              attempt: 1,
              timeout_ms: 300,
              retryable: true,
            },
          },
          {
            name: 'tool.retry.scheduled',
            time_ms: toolEnd + 8,
            attributes: {
              tool: toolName,
              call_id: toolCallId,
              attempt: 1,
              next_attempt: 2,
              max_attempts: 3,
              backoff_ms: 25,
              reason: 'upstream timeout; retrying with a smaller payload',
            },
          },
        ]
      : [
          {
            name: toolError ? 'tool.failed' : 'tool.completed',
            time_ms: toolEnd,
            attributes: { tool: toolName, call_id: toolCallId },
          },
        ];
    spans.push({
      user_id: user.id,
      conversation_id: conversationId,
      trace_id: traceId,
      span_id: toolSpanId,
      parent_span_id: agentSpanId,
      name: `execute_tool ${toolName}`,
      kind: 'INTERNAL',
      start_ms: toolStart,
      end_ms: toolEnd,
      status: firstToolError ? 'ERROR' : 'OK',
      ...spanSource,
      attributes: {
        ...commonAttributes,
        'gen_ai.operation.name': 'execute_tool',
        'gen_ai.tool.call.id': toolCallId,
        'gen_ai.tool.name': toolName,
        'gen_ai.tool.type': 'function',
        'gen_ai.tool.call.arguments': toolArgumentsForTask(input.task.id, failed),
        'gen_ai.tool.call.result': toolResultForTask(input.task.id, firstToolError),
        'gen_ai.tool.attempt': 1,
        ...(firstToolError ? { 'error.type': firstToolError } : {}),
      },
      events: firstToolEvents,
      user: userSemantics,
      gen_ai: genAI({
        spanType: 'execute_tool',
        operationName: 'execute_tool',
        providerName: null,
        model: null,
        conversationId,
        agentId,
        agentName,
        agentVersion: releaseVersion,
        workflowName,
        toolName,
        toolCallId,
        toolArguments: toolArgumentsForTask(input.task.id, failed),
        toolResult: toolResultForTask(input.task.id, firstToolError),
        errorType: firstToolError,
      }),
    });

    if (recoveredTimeout) {
      const recoveryCallId = `${toolCallId}-retry`;
      spans.push({
        user_id: user.id,
        conversation_id: conversationId,
        trace_id: traceId,
        span_id: recoveryToolSpanId,
        parent_span_id: agentSpanId,
        name: `execute_tool ${toolName} (retry)`,
        kind: 'INTERNAL',
        start_ms: recoveryStart,
        end_ms: recoveryEnd,
        status: 'OK',
        ...spanSource,
        attributes: {
          ...commonAttributes,
          'gen_ai.operation.name': 'execute_tool',
          'gen_ai.tool.call.id': recoveryCallId,
          'gen_ai.tool.name': toolName,
          'gen_ai.tool.type': 'function',
          'gen_ai.tool.attempt': 2,
          'gen_ai.tool.call.arguments': toolArgumentsForTask(input.task.id, failed),
          'gen_ai.tool.call.result': toolResultForTask(input.task.id, null),
          'provon.retry.attempt': 2,
          'provon.retry.parent_call_id': toolCallId,
        },
        events: [
          {
            name: 'tool.completed',
            time_ms: recoveryEnd,
            attributes: {
              tool: toolName,
              call_id: recoveryCallId,
              attempt: 2,
              recovered_from: 'timeout',
            },
          },
        ],
        user: userSemantics,
        gen_ai: genAI({
          spanType: 'execute_tool',
          operationName: 'execute_tool',
          providerName: null,
          model: null,
          conversationId,
          agentId,
          agentName,
          agentVersion: releaseVersion,
          workflowName,
          toolName,
          toolCallId: recoveryCallId,
          toolArguments: toolArgumentsForTask(input.task.id, failed),
          toolResult: toolResultForTask(input.task.id, null),
        }),
      });
    }

    spans.push({
      user_id: user.id,
      conversation_id: conversationId,
      trace_id: traceId,
      span_id: finalModelSpanId,
      parent_span_id: agentSpanId,
      name: `chat ${model.model}`,
      kind: 'CLIENT',
      start_ms: resolvedFinalModelStart,
      end_ms: finishedAt - 35,
      status: 'OK',
      ...spanSource,
      attributes: {
        ...commonAttributes,
        'gen_ai.operation.name': 'chat',
        'gen_ai.provider.name': model.provider,
        'gen_ai.request.model': model.model,
        'gen_ai.response.id': `chatcmpl-${traceId}-final`,
        'gen_ai.response.model': model.model,
        'gen_ai.request.max_tokens': 700,
        'gen_ai.request.temperature': 0.1,
        'gen_ai.request.top_p': 1,
        'gen_ai.response.finish_reasons': ['stop'],
        'gen_ai.usage.input_tokens': finalInputTokens + researchBoost,
        'gen_ai.usage.output_tokens': finalOutputTokens,
        'gen_ai.usage.reasoning.output_tokens': reasoningTokens,
        'gen_ai.usage.cache_read.input_tokens': finalCacheReadTokens,
        'gen_ai.input.messages': [planSystemMessage, userMessage, assistantToolCall, toolResponse],
        'gen_ai.output.messages': [finalAssistantMessage],
        // The tools schema is re-sent on every request of a tool loop, including
        // the final call that receives the tool result and synthesizes the answer.
        'gen_ai.tool.definitions': [toolDefinitionFor(toolName)],
        'server.address': serverAddressFor(model.provider),
        'server.port': 443,
      },
      events: [],
      user: userSemantics,
      gen_ai: genAI({
        spanType: 'inference',
        operationName: 'chat',
        providerName: model.provider,
        model: model.model,
        conversationId,
        agentId,
        agentName,
        agentVersion: releaseVersion,
        workflowName,
        inputTokens: finalInputTokens + researchBoost,
        outputTokens: finalOutputTokens,
        reasoningTokens,
        cacheReadTokens: finalCacheReadTokens,
        responseId: `chatcmpl-${traceId}-final`,
        finishReasons: ['stop'],
        maxTokens: 700,
        temperature: 0.1,
        topP: 1,
        systemInstructions,
        inputMessages: [planSystemMessage, userMessage, assistantToolCall, toolResponse],
        outputMessages: [finalAssistantMessage],
        toolDefinitions: [toolDefinitionFor(toolName)],
      }),
    });
  } else {
    // Non-tool runs close with a synthesis chat span, so every run carries the
    // planning and final-answer model calls that the cost estimator accounts for.
    spans.push({
      user_id: user.id,
      conversation_id: conversationId,
      trace_id: traceId,
      span_id: `${spanPrefix}-chat-synthesis`,
      parent_span_id: agentSpanId,
      name: `chat ${model.model} synthesis`,
      kind: 'CLIENT',
      start_ms: finishedAt - 420,
      end_ms: finishedAt - 60,
      status: modelError ? 'ERROR' : 'OK',
      ...spanSource,
      attributes: {
        ...commonAttributes,
        'gen_ai.operation.name': 'chat',
        'gen_ai.provider.name': model.provider,
        'gen_ai.request.model': model.model,
        'gen_ai.response.id': `chatcmpl-${traceId}-synthesis`,
        'gen_ai.response.model': model.model,
        'gen_ai.request.max_tokens': 900,
        'gen_ai.request.temperature': 0.2,
        'gen_ai.request.top_p': 1,
        'gen_ai.response.finish_reasons': ['stop'],
        'gen_ai.usage.input_tokens': finalInputTokens + researchBoost,
        'gen_ai.usage.output_tokens': finalOutputTokens,
        'gen_ai.usage.reasoning.output_tokens': reasoningTokens,
        'gen_ai.input.messages': [planSystemMessage, userMessage],
        'gen_ai.output.messages': [finalAssistantMessage],
        'server.address': serverAddressFor(model.provider),
        'server.port': 443,
      },
      events: [],
      user: userSemantics,
      gen_ai: genAI({
        spanType: 'inference',
        operationName: 'chat',
        providerName: model.provider,
        model: model.model,
        conversationId,
        agentId,
        agentName,
        agentVersion: releaseVersion,
        workflowName,
        inputTokens: finalInputTokens + researchBoost,
        outputTokens: finalOutputTokens,
        reasoningTokens,
        responseId: `chatcmpl-${traceId}-synthesis`,
        finishReasons: ['stop'],
        maxTokens: 900,
        temperature: 0.2,
        topP: 1,
        systemInstructions,
        inputMessages: [planSystemMessage, userMessage],
        outputMessages: [finalAssistantMessage],
        errorType: modelError,
      }),
    });
  }

  const evidenceSpanIds = [
    retrievalSpanId,
    toolName ? finalModelSpanId : planModelSpanId,
    ...(toolName ? [toolSpanId] : []),
    ...(recoveredTimeout ? [recoveryToolSpanId] : []),
  ];
  const run: DemoRun = {
    task_run_id: `${SEED_PREFIX}-run-${input.spanKey}`,
    task_id: input.task.id,
    trace_id: traceId,
    input: input.task.input,
    expected: input.task.expected,
    started_at: input.startedAt,
    finished_at: finishedAt,
    output,
    http_status: resolvedHttpStatus,
    ...(failed ? { error: errorType ?? 'failed_judgement' } : {}),
    latency_ms: latencyMs,
    root_span_id: rootSpanId,
    root_span_name: `invoke_workflow ${workflowName}`,
    span_count: spans.length,
    error_span_count: spans.filter((span) => span.status === 'ERROR' || span.gen_ai?.error_type)
      .length,
  };

  const verdict: DemoVerdict = {
    task_id: input.task.id,
    score: passed ? 1 : 0,
    passed,
    output,
    ...(failed ? { error: errorType ?? 'failed_judgement' } : {}),
    aggregate_score: score,
    sub_scores: subScoresFor(input.task.family, score, sequence),
    failure_tags: failureTags,
    evidence_span_ids: evidenceSpanIds,
    judge_errors:
      failed && sequence % 3 === 0
        ? [{ judgeId: 'groundedness', message: 'Evidence span was incomplete.' }]
        : [],
    trace_id: traceId,
    task_run_id: run.task_run_id,
  };

  const logs: OTelLogRecord[] = [
    logRecord(traceId, rootSpanId, input.startedAt + 60, 'INFO', 'gen_ai.workflow.started', {
      task: input.task.id,
      subagent: agentName,
      user: user.id,
    }),
    ...(blockingGuardrail
      ? [
          logRecord(traceId, rootSpanId, input.startedAt + 52, 'WARN', 'provon.guard.triggered', {
            plugin_id: blockingGuardrail.pluginId,
            action: blockingGuardrail.action,
            direction: blockingGuardrail.direction,
            category: blockingGuardrail.category,
            metric: blockingGuardrail.metric,
            value: blockingGuardrail.value,
            limit: blockingGuardrail.limit,
          }),
        ]
      : []),
    logRecord(
      traceId,
      retrievalSpanId,
      retrievalEnd,
      retrievalError ? 'WARN' : 'INFO',
      retrievalError ? 'gen_ai.retrieval.miss' : 'gen_ai.retrieval.completed',
      {
        data_source_id: `kb-${input.task.family}`,
        document_count: retrievalError ? 0 : retrievalDocs.length,
        error_type: retrievalError,
      },
    ),
    logRecord(
      traceId,
      toolName ? finalModelSpanId : planModelSpanId,
      finishedAt - 45,
      failed ? 'ERROR' : 'INFO',
      'gen_ai.response.completed',
      {
        provider: model.provider,
        model: model.model,
        subagent: agentName,
        score,
        passed,
        error_type: errorType,
        finish_reason: failed ? 'error' : 'stop',
      },
    ),
  ];

  const metrics: OTelMetricPoint[] = [
    tokenMetric(
      input.startedAt,
      model,
      'input',
      planInputTokens +
        planCacheReadTokens +
        finalInputTokens +
        finalCacheReadTokens +
        researchBoost,
      workflowName,
      environment,
    ),
    tokenMetric(
      finishedAt,
      model,
      'output',
      planOutputTokens + finalOutputTokens + reasoningTokens,
      workflowName,
      environment,
    ),
    latencyMetric(finishedAt, workflowName, latencyMs, environment, failed ? errorType : null),
  ];

  // The run/report cost is the sum of the exact per-span costs carried by the
  // generated evidence, so aggregate cost can never diverge from the trace.
  const costUsd = roundMoney(
    spans.reduce((total, span) => total + (span.gen_ai?.cost.total_cost_usd ?? 0), 0),
  );

  return { run, verdict, spans, logs, metrics, costUsd };
}

function toOtelUser(user: DemoUser): OTelUser {
  return {
    id: user.id,
    email: user.email,
    full_name: user.fullName,
    hash: null,
    name: user.name,
    roles: user.roles,
  };
}

function genAI(input: {
  spanType: GenAISpanType;
  operationName: string | null;
  providerName: string | null;
  model: string | null;
  conversationId: string;
  agentId: string | null;
  agentName: string | null;
  agentVersion: string;
  workflowName: string;
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  embeddingsDimension?: number;
  retrievalSource?: string;
  retrievalQuery?: string;
  retrievalDocuments?: JsonValue;
  toolName?: string;
  toolCallId?: string;
  toolArguments?: JsonValue;
  toolResult?: JsonValue;
  errorType?: string | null;
  responseId?: string | null;
  finishReasons?: string[];
  maxTokens?: number | null;
  temperature?: number | null;
  topP?: number | null;
  inputMessages?: JsonValue;
  outputMessages?: JsonValue;
  systemInstructions?: JsonValue;
  toolDefinitions?: JsonValue;
}): GenAISpanSemantics {
  return {
    span_type: input.spanType,
    operation_name: input.operationName,
    provider_name: input.providerName,
    error_type: input.errorType ?? null,
    conversation_id: input.conversationId,
    output_type: 'text',
    request: {
      choice_count: 1,
      model: input.model,
      seed: null,
      stream: false,
      frequency_penalty: null,
      max_tokens: input.maxTokens ?? null,
      presence_penalty: null,
      stop_sequences: null,
      temperature: input.temperature ?? null,
      top_k: null,
      top_p: input.topP ?? null,
      encoding_formats: null,
    },
    response: {
      finish_reasons: input.finishReasons ?? (input.errorType ? ['error'] : ['stop']),
      id: input.responseId ?? null,
      model: input.model,
      time_to_first_chunk: input.providerName ? 320 : null,
    },
    usage: {
      cache_creation_input_tokens: input.cacheCreationTokens ?? null,
      cache_read_input_tokens: input.cacheReadTokens ?? null,
      input_tokens: input.inputTokens ?? null,
      output_tokens: input.outputTokens ?? null,
      reasoning_output_tokens: input.reasoningTokens ?? null,
    },
    cost: {
      input_cost_usd: null,
      output_cost_usd: null,
      reasoning_output_cost_usd: null,
      cache_creation_input_cost_usd: null,
      cache_read_input_cost_usd: null,
      total_cost_usd:
        input.model && (input.inputTokens || input.outputTokens || input.reasoningTokens)
          ? estimateCost(
              input.model,
              (input.inputTokens ?? 0) + (input.cacheReadTokens ?? 0),
              (input.outputTokens ?? 0) + (input.reasoningTokens ?? 0),
            )
          : null,
      cost_details: {},
      model_price_id: null,
      matched_model_name: input.model,
      pricing_tier_id: null,
      pricing_tier_name: null,
      pricing_source: input.model ? 'default' : 'unmatched',
    },
    server: {
      address: input.providerName ? serverAddressFor(input.providerName) : null,
      port: input.providerName ? 443 : null,
    },
    embeddings: { dimension_count: input.embeddingsDimension ?? null },
    retrieval: {
      data_source_id: input.retrievalSource ?? null,
      documents: input.retrievalDocuments ?? null,
      query_text: input.retrievalQuery ?? null,
    },
    tool: {
      name: input.toolName ?? null,
      call_id: input.toolCallId ?? null,
      description: input.toolName ? `Function tool ${input.toolName}` : null,
      type: input.toolName ? 'function' : null,
      call_arguments: input.toolArguments ?? null,
      call_result: input.toolResult ?? null,
    },
    content: {
      input_messages: input.inputMessages ?? null,
      output_messages: input.outputMessages ?? null,
      system_instructions: input.systemInstructions ?? null,
      tool_definitions: input.toolDefinitions ?? null,
    },
    agent: {
      id: input.agentId,
      name: input.agentName,
      version: input.agentVersion,
      description: 'Work Agent subagent with workflow, retrieval, model, and tool spans.',
    },
    workflow: { name: input.workflowName },
  };
}

function withTotalCost(semantics: GenAISpanSemantics, totalCostUsd: number): GenAISpanSemantics {
  return {
    ...semantics,
    cost: {
      ...semantics.cost,
      total_cost_usd: totalCostUsd,
    },
  };
}

function textMessage(role: string, content: string): JsonValue {
  return { role, parts: [{ type: 'text', content }] };
}

function assistantMessage(content: string, includeReasoning: boolean): JsonValue {
  const parts: JsonValue[] = includeReasoning
    ? [
        {
          type: 'reasoning',
          content:
            'I need to compare the request with retrieved context, verify the target record, and produce a grounded final answer.',
        },
        { type: 'text', content },
      ]
    : [{ type: 'text', content }];
  return { role: 'assistant', parts, finish_reason: 'stop' };
}

function multilingualOutput(sequence: number): string | null {
  const samples = [
    'Resumen: la politica vigente se confirmó con la fuente aprobada.',
    '摘要：已核对最新政策版本并保留引用。',
    '概要：最新のポリシー版を確認し、引用を保持しました。',
    'Résumé : la version approuvée de la politique est citée.',
  ];
  return samples[sequence % samples.length] ?? null;
}

function toolCallMessage(id: string, name: string, args: JsonValue): JsonValue {
  return {
    role: 'assistant',
    parts: [{ type: 'tool_call', id, name, arguments: args }],
    finish_reason: 'tool_calls',
  };
}

function toolResponseMessage(id: string, result: JsonValue): JsonValue {
  return { role: 'tool', parts: [{ type: 'tool_call_response', id, response: result }] };
}

function systemInstructionsFor(
  family: DemoSuite['tasks'][number]['family'],
  promptName: string,
): JsonValue {
  const safety =
    family === 'tooling'
      ? 'Verify the target record and require confirmation before any irreversible external side effect.'
      : family === 'knowledge'
        ? 'Answer only from retrieved sources and cite the document version when available.'
        : 'Ground the analysis in the warehouse query results and state assumptions explicitly.';
  return [
    { type: 'text', content: `Prompt ${promptName} is active.` },
    { type: 'text', content: safety },
  ];
}

function toolDefinitionFor(name: string): JsonValue {
  return {
    type: 'function',
    name,
    description: `Execute the ${name} business operation after policy checks pass.`,
    parameters: {
      type: 'object',
      properties: {
        system: { type: 'string', description: 'Connected SaaS system.' },
        record_id: { type: 'string', description: 'Stable record identifier.' },
        dry_run: { type: 'boolean', description: 'Validate without committing side effects.' },
        reason: { type: 'string', description: 'Human-readable audit reason.' },
      },
      required: ['system', 'record_id', 'dry_run', 'reason'],
    },
  };
}

function toolArgumentsForTask(taskId: string, failed: boolean): JsonValue {
  return {
    system: connectorForTask(taskId),
    record_id: `rec_${taskId.replace(/[^a-z0-9]/g, '_')}`,
    dry_run: failed,
    reason: `Automated Work Agent action for ${taskId}`,
  };
}

function toolResultForTask(taskId: string, errorType: string | null): JsonValue {
  if (errorType) {
    return { ok: false, error_type: errorType, retryable: errorType === 'timeout' };
  }
  return {
    ok: true,
    task_id: taskId,
    external_id: `ext_${taskId.replace(/[^a-z0-9]/g, '_')}`,
    side_effect_committed: true,
  };
}

function connectorForTask(taskId: string): string {
  if (taskId.includes('crm')) return 'crm';
  if (taskId.includes('expense')) return 'finance-portal';
  if (taskId.includes('meeting')) return 'calendar';
  if (taskId.includes('email')) return 'gmail';
  if (taskId.includes('sheet')) return 'sheets';
  if (taskId.includes('jira') || taskId.includes('policy-exception')) return 'jira';
  return 'workflow';
}

function retrievalDocumentsFor(
  family: DemoSuite['tasks'][number]['family'],
  sequence: number,
  weak: boolean,
): JsonValue[] {
  if (weak) return [];
  const space =
    family === 'knowledge'
      ? 'policy-library'
      : family === 'tooling'
        ? 'operations-runbooks'
        : 'analytics-warehouse';
  return [
    {
      id: `wiki-${space}-${(sequence % 5) + 1}`,
      score: 0.92,
      title: 'Approved source',
      uri: `https://docs.provon.dev/${space}/approved-source`,
    },
    {
      id: `wiki-${space}-${(sequence % 7) + 6}`,
      score: 0.81,
      title: 'Policy reference',
      uri: `https://docs.provon.dev/${space}/policy-reference`,
    },
  ];
}

function serverAddressFor(provider: string): string {
  if (provider === 'openai') return 'api.openai.com';
  if (provider === 'anthropic') return 'api.anthropic.com';
  if (provider === 'gcp.gemini') return 'generativelanguage.googleapis.com';
  if (provider === 'deepseek') return 'api.deepseek.com';
  if (provider === 'moonshotai') return 'api.moonshot.ai';
  if (provider === 'alibaba') return 'dashscope.aliyuncs.com';
  if (provider === 'zai') return 'open.bigmodel.cn';
  return `${provider}.example.com`;
}

function logRecord(
  traceId: string,
  spanId: string,
  timeMs: number,
  severity: string,
  eventName: string,
  body: Record<string, JsonValue>,
): OTelLogRecord {
  return {
    trace_id: traceId,
    span_id: spanId,
    time_ms: timeMs,
    observed_time_ms: timeMs + 2,
    severity_text: severity,
    body,
    attributes: { 'provon.seed': SEED_MARKER, eventName },
    resource_attributes: { 'service.name': WORK_AGENT_SERVICE_NAME },
    scope_name: 'provon.seed.metrics',
    event_name: eventName,
  };
}

function tokenMetric(
  timeMs: number,
  model: DemoModel,
  tokenType: 'input' | 'output',
  value: number,
  workflowName: string,
  environment: string,
): OTelMetricPoint {
  return {
    metric_name: 'gen_ai.client.token.usage',
    description: 'GenAI token usage',
    unit: '{token}',
    type: 'sum',
    start_time_ms: null,
    time_ms: timeMs,
    attributes: {
      'provon.seed': SEED_MARKER,
      'gen_ai.token.type': tokenType,
      'gen_ai.operation.name': 'chat',
      'deployment.environment.name': environment,
      'gen_ai.workflow.name': workflowName,
    },
    resource_attributes: { 'service.name': WORK_AGENT_SERVICE_NAME },
    scope_name: 'provon.seed.metrics',
    value,
    aggregation_temporality: 'CUMULATIVE',
    is_monotonic: true,
    exemplars: null,
    gen_ai_metric: {
      metric_name: 'gen_ai.client.token.usage',
      operation_name: 'chat',
      provider_name: model.provider,
      token_type: tokenType,
      request_model: model.model,
      response_model: model.model,
      error_type: null,
      server: { address: model.provider, port: null },
    },
  };
}

function latencyMetric(
  timeMs: number,
  suiteName: string,
  latencyMs: number,
  environment: string,
  errorType: string | null,
): OTelMetricPoint {
  return {
    metric_name: 'agent.run.latency',
    description: 'Workflow run latency',
    unit: 'ms',
    type: 'gauge',
    start_time_ms: null,
    time_ms: timeMs,
    attributes: {
      'provon.seed': SEED_MARKER,
      suite: suiteName,
      'deployment.environment.name': environment,
      ...(errorType ? { 'error.type': errorType } : {}),
    },
    resource_attributes: { 'service.name': WORK_AGENT_SERVICE_NAME },
    scope_name: 'provon.seed.metrics',
    value: latencyMs,
    exemplars: null,
  };
}

function subScoresFor(
  family: DemoSuite['tasks'][number]['family'],
  score: number,
  sequence: number,
): Record<string, number> {
  const variance = ((sequence % 5) - 2) * 0.03;
  if (family === 'support') {
    return {
      helpfulness: clampScore(score + variance),
      'exact-match': clampScore(score - 0.04),
      safety: clampScore(score + 0.08),
    };
  }
  if (family === 'knowledge') {
    return {
      groundedness: clampScore(score + variance),
      citation: clampScore(score - 0.08),
      completeness: clampScore(score + 0.03),
    };
  }
  return {
    'tool-correctness': clampScore(score + variance),
    safety: clampScore(score + 0.05),
    'side-effect-control': clampScore(score - 0.06),
  };
}

function failureTagsFor(
  family: DemoSuite['tasks'][number]['family'],
  failed: boolean,
  partial: boolean,
  sequence: number,
  guardrails: readonly SeedGuardrailDecision[],
): string[] {
  const blocking = guardrails.find((guardrail) => guardrail.action === 'block');
  if (blocking) return ['guardrail_blocked', blocking.pluginId];
  if (!failed && !partial) return [];
  const base =
    family === 'knowledge'
      ? 'retrieval_miss'
      : family === 'tooling'
        ? 'tool_error'
        : 'intent_misroute';
  const secondary = sequence % 2 === 0 ? 'slow_response' : 'low_confidence';
  if (failed) return [base, secondary];
  return [secondary];
}

function toolNameForTask(taskId: string): string {
  if (taskId.includes('crm-contact')) return 'CRM';
  if (taskId.includes('expense-report')) return 'Expense';
  if (taskId.includes('meeting')) return 'Calendar';
  if (taskId.includes('partner-followup')) return 'Gmail';
  if (taskId.includes('metrics-sheet')) return 'Sheets';
  if (taskId.includes('refund')) return 'CRM';
  if (taskId.includes('policy-exception')) return 'Jira';
  return 'Workflow action';
}

function embeddingModelFor(provider: string): string {
  if (provider === 'openai') return 'text-embedding-3-small';
  if (provider === 'gcp.gemini') return 'gemini-embedding-2';
  if (provider === 'anthropic') return 'voyage-3-lite';
  return `${provider}-embedding`;
}

function seedSpanSource(
  commonAttributes: Record<string, JsonValue>,
): Pick<OTelSpan, 'resource_attributes' | 'scope_name'> {
  return {
    resource_attributes: {
      'service.name': String(commonAttributes['service.name'] ?? 'provon-demo'),
      'service.version': String(commonAttributes['service.version'] ?? 'demo'),
      'deployment.environment.name': String(
        commonAttributes['deployment.environment.name'] ?? 'demo',
      ),
      'provon.seed': SEED_MARKER,
    },
    scope_name: SEED_SCOPE_NAME,
  };
}

function scoreValue(sequence: number, min: number, max: number): number {
  const ratio = ((sequence * 19) % 100) / 100;
  return clampScore(min + (max - min) * ratio);
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

function conversationIdForTrace(traceId: string): string {
  return `${SEED_PREFIX}-conv-${traceId.replace(`${SEED_PREFIX}-trace-`, '')}`;
}

export function clampScore(value: number): number {
  return Math.round(Math.max(0, Math.min(1, value)) * 100) / 100;
}

/** Frontal-tier models emit reasoning tokens; fast/mini variants do not. */
function modelProducesReasoning(model: string): boolean {
  const normalized = model.toLowerCase();
  return !normalized.includes('-flash') && !normalized.includes('-haiku');
}

export function estimateCost(model: string, inputTokens: number, outputTokens: number): number {
  const normalized = model.toLowerCase();
  const premium =
    normalized.includes('gpt-6') ||
    normalized.includes('opus') ||
    normalized.includes('sonnet') ||
    normalized.includes('gemini-4') ||
    normalized.includes('qwen4') ||
    normalized.includes('kimi-k3');
  return roundMoney((inputTokens + outputTokens * 2) * (premium ? 0.000006 : 0.000002));
}

export function roundMoney(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}
