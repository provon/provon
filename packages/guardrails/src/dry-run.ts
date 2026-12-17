import type {
  GuardrailDecisionAction,
  GuardrailDecision,
  GuardrailDirection,
  GuardrailPosture,
  GuardrailRule,
  GuardrailEndpoint,
  GuardrailCheckRecord,
  GuardrailOutputContent,
} from './types.js';
import { isRecord } from './json.js';
import { guardrailDescriptor } from './catalog.js';
import { compareGuardrailRules, guardrailRulePriority } from './evaluation-order.js';
import { prepareGuardrailChecks } from './checks.js';
import { extractSystemPromptText } from './rules/system-prompt-leak/system-prompt.js';
import { guardrailCheckRecord } from './check-record.js';
import type { GuardrailSample, GuardrailCheckServices } from './check-types.js';
import type { InvokeGuardrailModel } from './model-call.js';

export interface GuardrailDryRunResult {
  pluginId: string;
  policyId?: string;
  priority: number;
  verdict: 'pass' | 'not_evaluated' | GuardrailDecisionAction;
  decision: GuardrailDecision | null;
  checks: GuardrailCheckRecord[];
}

/** Each rule receives the original sample; only its own dependent steps share state. */
export async function dryRunGuardrails(input: {
  /** Request-scoped simulation posture; defaults to production `enforce`. */
  posture?: GuardrailPosture;
  rules: readonly GuardrailRule[];
  direction: GuardrailDirection;
  sample: unknown;
  invokeModel?: InvokeGuardrailModel;
  resolveDefaultModel?: GuardrailCheckServices['resolveDefaultModel'];
  validateJsonSchema?: GuardrailCheckServices['validateJsonSchema'];
  requestBody?: Record<string, unknown> | null;
  content?: readonly GuardrailOutputContent[];
  endpoint?: GuardrailEndpoint;
}): Promise<{ direction: GuardrailDirection; results: GuardrailDryRunResult[] }> {
  const posture = input.posture ?? 'enforce';
  const normalized = normalizeSample(input.sample);
  const endpoint = input.endpoint ?? sampleEndpoint(input.requestBody ?? normalized.body);
  const sample: GuardrailSample =
    input.direction === 'input'
      ? { direction: 'input', bodyText: normalized.text, body: normalized.body, endpoint }
      : {
          direction: 'output',
          bodyText: normalized.text,
          candidate: normalized.text,
          requestBody: input.requestBody ?? normalized.body,
          content: input.content,
          systemPrompt: extractSystemPromptText(input.requestBody ?? normalized.body) ?? undefined,
          bufferedStream: false,
          endpoint,
        };
  const services = {
    invokeModel: input.invokeModel,
    resolveDefaultModel: input.resolveDefaultModel,
    validateJsonSchema: input.validateJsonSchema,
    resolveContextWindow: async () => null,
    now: Date.now,
    dryRun: true,
  };
  const results: GuardrailDryRunResult[] = [];
  for (const rule of [...input.rules]
    .filter((rule) => rule.enabled && guardrailDescriptor(rule.id))
    .sort(compareGuardrailRules)) {
    const checks = prepareGuardrailChecks({
      posture,
      direction: input.direction,
      rule,
    });
    const rows = new Map<
      string | undefined,
      { decisions: GuardrailDecision[]; notEvaluated: boolean }
    >();
    if (!checks.length) rows.set(undefined, { decisions: [], notEvaluated: true });
    const records: GuardrailCheckRecord[] = [];
    for (const check of checks) {
      const row = rows.get(check.policyId) ?? { decisions: [], notEvaluated: false };
      rows.set(check.policyId, row);
      if (check.active && !check.active()) continue;
      if (row.decisions.some((decision) => decision.action === 'block')) continue;
      const startedAtMs = services.now();
      const result = await check.check(sample, services);
      records.push(guardrailCheckRecord(check, sample, result, startedAtMs, services.now()));
      if (result.status === 'checked') row.decisions.push(...result.decisions);
      else row.notEvaluated = true;
    }
    for (const [policyId, row] of rows) {
      const decision =
        row.decisions.find((decision) => decision.action === 'block') ?? row.decisions[0] ?? null;
      results.push({
        pluginId: rule.id,
        priority: guardrailRulePriority(rule),
        verdict: decision?.action ?? (row.notEvaluated ? 'not_evaluated' : 'pass'),
        decision,
        checks: records.filter((record) => record.policyId === policyId),
        ...(policyId ? { policyId } : {}),
      });
    }
  }
  return { direction: input.direction, results };
}

function normalizeSample(value: unknown): { text: string; body: Record<string, unknown> | null } {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  let parsed: unknown = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      parsed = null;
    }
  }
  return { text, body: isRecord(parsed) ? parsed : null };
}
function sampleEndpoint(body: Record<string, unknown> | null): GuardrailEndpoint | null {
  if (!body) return null;
  if (body.input !== undefined || body.instructions !== undefined) return 'responses';
  if (body.system !== undefined) return 'messages';
  return Array.isArray(body.messages) ? 'chat-completions' : null;
}
