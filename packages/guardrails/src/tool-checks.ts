import type {
  GuardrailConfig,
  GuardrailPosture,
  GuardrailRule,
  GuardrailDecision,
  GuardrailCheckRecord,
  AgentToolEvidence,
} from './types.js';
import type { GuardrailCheckServices } from './check-types.js';
import { prepareOutputGuardrails, reviewOutputGuardrails } from './output-review.js';
import { evaluateInputGuardrails } from './input.js';
import { mapJsonStrings } from './json-strings.js';
import { agentHookGuardrailDescriptors } from './catalog.js';

export interface ToolCheckResult {
  blockingDecision: GuardrailDecision | null;
  decisions: GuardrailDecision[];
  checks: GuardrailCheckRecord[];
}
export interface ToolCheckInput {
  config: GuardrailConfig;
  rules: readonly GuardrailRule[];
  toolName: string;
  /** Request-scoped simulation posture; production callers omit it (enforce). */
  posture?: GuardrailPosture;
}

const TOOL_CALL_DENY_RULE = 'provon.guard.tool-call-denylist';

/**
 * Rules a local agent hook may evaluate before executing a tool call. They are
 * all output-direction rules because the proposed arguments are reviewed before
 * the tool runs; request-budget and input-injection rules do not apply here.
 * The set is owned by the catalog so hook support cannot drift from rule
 * capabilities.
 */
const AGENT_TOOL_CALL_RULES: ReadonlySet<string> = new Set(
  agentHookGuardrailDescriptors().map((descriptor) => descriptor.id),
);

async function reviewToolCall(
  input: ToolCheckInput & {
    arguments: unknown;
    ruleIds: ReadonlySet<string>;
    evidence?: AgentToolEvidence;
    services?: Partial<GuardrailCheckServices>;
  },
): Promise<ToolCheckResult> {
  const checks: GuardrailCheckRecord[] = [];
  const rules = input.rules.filter((rule) => input.ruleIds.has(rule.id));
  const posture = input.posture ?? 'enforce';
  const plan = prepareOutputGuardrails(posture, rules);
  const text = JSON.stringify(input.arguments ?? {});
  const result = await reviewOutputGuardrails({
    ...input.services,
    checks: plan.checks,
    bodyText: text,
    candidate: text,
    content: [
      { kind: 'tool_arguments', text, toolName: input.toolName, location: { path: '/arguments' } },
    ],
    requestBody: null,
    endpoint: null,
    bufferedStream: false,
    ...(input.evidence ? { evidence: input.evidence } : {}),
    resolveContextWindow: input.services?.resolveContextWindow ?? (async () => null),
    now: input.services?.now ?? Date.now,
    onCheck: (record) => {
      checks.push(record);
      input.services?.onCheck?.(record);
    },
  });
  // Detached audit model checks are observations; without awaiting them an
  // audit-mode semantic review would silently disappear from the decisions.
  // A failed observation must not discard the ones that produced verdicts.
  const observations = await Promise.allSettled(result.observations);
  return {
    decisions: [...result.decisions, ...fulfilledDecisions(observations)],
    blockingDecision: result.blockingDecision,
    checks,
  };
}

/** Additional deny conditions never grant authorization. Called after MCP access checks. */
export async function checkToolCall(
  input: ToolCheckInput & { arguments: unknown },
): Promise<ToolCheckResult> {
  return reviewToolCall({
    ...input,
    ruleIds: new Set([TOOL_CALL_DENY_RULE]),
  });
}

/**
 * Reviews a proposed local-agent tool call against the project's guardrail
 * policy before execution. This is the decision path for PreToolUse hooks; it
 * never executes or rewrites the tool call.
 *
 * The `evidence` envelope is the authority input: the pending action is
 * carried as its own field rather than inferred from the tail of a provider
 * payload, so the reviewed action cannot be confused with conversation history.
 */
export async function checkAgentToolCall(
  input: ToolCheckInput & {
    evidence: AgentToolEvidence;
    services?: Partial<GuardrailCheckServices>;
  },
): Promise<ToolCheckResult> {
  return reviewToolCall({
    ...input,
    arguments: input.evidence.pendingToolCall.arguments ?? {},
    evidence: input.evidence,
    ruleIds: AGENT_TOOL_CALL_RULES,
  });
}

/** Tool output is untrusted content; inspecting it never changes the caller's authority. */
export async function checkToolResult(
  input: ToolCheckInput & {
    content: unknown;
    structuredContent?: unknown;
    services?: Partial<GuardrailCheckServices>;
  },
): Promise<ToolCheckResult> {
  const checks: GuardrailCheckRecord[] = [];
  const rules = input.rules.filter(
    (rule) =>
      rule.enabled &&
      rule.id === 'provon.guard.injection' &&
      rule.config?.scanToolResults !== false,
  );
  if (!rules.length) return { checks, decisions: [], blockingDecision: null };
  const texts: string[] = [];
  const collect = async (text: string) => {
    if (text.trim()) texts.push(text);
    return text;
  };
  // Only provider-declared text enters the model; image/audio bytes are not prose.
  if (typeof input.content === 'string') await collect(input.content);
  else if (Array.isArray(input.content)) {
    for (const block of input.content) {
      if (!block || typeof block !== 'object') continue;
      const part = block as Record<string, unknown>;
      if (part.type === 'text' && typeof part.text === 'string') await collect(part.text);
      if (part.type === 'resource' && part.resource && typeof part.resource === 'object') {
        const resource = part.resource as Record<string, unknown>;
        if (typeof resource.text === 'string') await collect(resource.text);
      }
    }
  }
  if (input.structuredContent !== undefined)
    await mapJsonStrings(input.structuredContent, '/structuredContent', collect);
  const body = {
    messages: [
      {
        role: 'tool',
        name: input.toolName,
        tool_call_id: 'checked-tool-result',
        content: texts.join('\n'),
      },
    ],
  };
  const evaluated = await evaluateInputGuardrails({
    ...input.services,
    posture: input.posture ?? 'enforce',
    rules: rules.map((rule) => ({
      ...rule,
      config: { ...rule.config, scanUserMessages: false, maxTargets: 1 },
    })),
    body,
    bodyText: JSON.stringify(body),
    endpoint: 'chat-completions',
    resolveContextWindow: input.services?.resolveContextWindow ?? (async () => null),
    now: input.services?.now ?? Date.now,
    onCheck: (record) => {
      checks.push(record);
      input.services?.onCheck?.(record);
    },
  });
  const observations = await Promise.allSettled(evaluated.observations);
  return {
    blockingDecision: evaluated.blockingDecision,
    decisions: [...evaluated.decisions, ...fulfilledDecisions(observations)],
    checks,
  };
}

function fulfilledDecisions(
  observations: readonly PromiseSettledResult<GuardrailDecision[]>[],
): GuardrailDecision[] {
  return observations.flatMap((observation) =>
    observation.status === 'fulfilled' ? observation.value : [],
  );
}
