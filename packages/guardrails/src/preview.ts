import { evaluateInputGuardrails } from './input.js';
import { prepareOutputGuardrails, reviewOutputGuardrails } from './output-review.js';
import { checkAgentToolCall, checkToolResult } from './tool-checks.js';
import { extractSystemPromptText } from './rules/system-prompt-leak/system-prompt.js';
import { parseJsonRecord } from './json.js';
import type { GuardrailCheckServices } from './check-types.js';
import type {
  GuardrailConfig,
  GuardrailPosture,
  GuardrailRule,
  GuardrailEndpoint,
  GuardrailOutputContent,
  GuardrailDecision,
  GuardrailCheckRecord,
} from './types.js';

export type GuardrailPreviewTarget = 'input' | 'output' | 'tool_call' | 'tool_result';
export interface GuardrailPreviewResult {
  outcome: 'allowed' | 'blocked' | 'not_evaluated';
  blockingDecision: GuardrailDecision | null;
  decisions: GuardrailDecision[];
  checks: GuardrailCheckRecord[];
  finalText: string;
  finalContent?: readonly GuardrailOutputContent[];
  matchesExpected?: boolean;
}
/** Real orchestration against a supplied sample. Never generates an answer or executes a tool. */
export async function previewGuardrails(input: {
  config: GuardrailConfig;
  rules: readonly GuardrailRule[];
  target: GuardrailPreviewTarget;
  sample: unknown;
  endpoint: GuardrailEndpoint | null;
  requestBody?: Record<string, unknown> | null;
  content?: readonly GuardrailOutputContent[];
  toolName?: string;
  expected?: 'allow' | 'block';
  /** Simulation posture for the dry-run panel; defaults to production `enforce`. */
  posture?: GuardrailPosture;
  services?: Partial<GuardrailCheckServices>;
}): Promise<GuardrailPreviewResult> {
  const posture = input.posture ?? 'enforce';
  const checks: GuardrailCheckRecord[] = [];
  const text = typeof input.sample === 'string' ? input.sample : JSON.stringify(input.sample ?? '');
  const services: GuardrailCheckServices = {
    ...input.services,
    resolveContextWindow: input.services?.resolveContextWindow ?? (async () => null),
    now: input.services?.now ?? Date.now,
    dryRun: true,
    onCheck: (record) => checks.push(record),
  };
  let decisions: GuardrailDecision[];
  let blockingDecision: GuardrailDecision | null;
  let finalText = text;
  let finalContent = input.content;
  if (input.target === 'tool_call') {
    // The agent PreToolUse hook reviews denylist, PII, secret leak, word list
    // and semantic policies; the preview must answer the same question. A
    // preview has no conversation, so the authorization rule reports
    // `not_evaluated` exactly as it would for a hook without a transcript.
    const callArguments =
      typeof input.sample === 'string' ? JSON.parse(input.sample) : input.sample;
    const result = await checkAgentToolCall({
      config: input.config,
      posture,
      rules: input.rules,
      toolName: input.toolName ?? '',
      evidence: {
        conversation: null,
        pendingToolCall: {
          kind: 'native_tool',
          name: input.toolName ?? '',
          arguments: callArguments,
          argumentsTruncated: false,
        },
        runtime: { sandboxMode: 'unknown', approvalPolicy: 'unknown', network: 'unknown' },
        agent: { origin: 'unknown', delegationDepth: 0 },
        workspace: null,
        projectInstructions: [],
      },
      services,
    });
    decisions = result.decisions;
    // A hook boundary cannot rewrite tool-call arguments, so an enforced
    // transform decision denies the call, matching the unified tool-call pre evaluation.
    // Audit posture downgrades transforms to `audit` + `wouldAction`, so an
    // actual `transform` action only exists when the rule is enforced.
    blockingDecision =
      result.blockingDecision ??
      result.decisions.find((decision) => decision.action === 'transform') ??
      null;
  } else if (input.target === 'tool_result') {
    const result = await checkToolResult({
      config: input.config,
      posture,
      rules: input.rules,
      toolName: input.toolName ?? '',
      content:
        input.sample &&
        typeof input.sample === 'object' &&
        !Array.isArray(input.sample) &&
        'content' in input.sample
          ? input.sample.content
          : input.sample,
      structuredContent:
        input.sample &&
        typeof input.sample === 'object' &&
        !Array.isArray(input.sample) &&
        'structuredContent' in input.sample
          ? input.sample.structuredContent
          : undefined,
      services,
    });
    decisions = result.decisions;
    blockingDecision = result.blockingDecision;
  } else if (input.target === 'input') {
    const body = parseJsonRecord(text);
    const result = await evaluateInputGuardrails({
      ...services,
      posture,
      rules: input.rules,
      body,
      bodyText: text,
      endpoint: input.endpoint,
    });
    decisions = [...result.decisions, ...(await Promise.all(result.observations)).flat()];
    blockingDecision = result.blockingDecision;
    finalText = result.bodyText;
  } else {
    const plan = prepareOutputGuardrails(posture, input.rules, input.requestBody);
    const result = await reviewOutputGuardrails({
      ...services,
      checks: plan.checks,
      bodyText: text,
      candidate: input.content
        ? JSON.stringify({
            text: input.content
              .filter((item) => item.kind === 'text')
              .map((item) => item.text)
              .join('\n'),
            tool_calls: input.content
              .filter((item) => item.kind === 'tool_arguments')
              .map((item) => ({ name: item.toolName, arguments: item.text })),
          })
        : text,
      content: input.content,
      requestBody: input.requestBody ?? null,
      systemPrompt: extractSystemPromptText(input.requestBody ?? null) ?? undefined,
      endpoint: input.endpoint,
      bufferedStream: false,
    });
    decisions = [...result.decisions, ...(await Promise.all(result.observations)).flat()];
    blockingDecision = result.blockingDecision;
    finalText = result.bodyText;
    finalContent = result.content;
  }
  const outcome = blockingDecision
    ? 'blocked'
    : checks.some((check) => check.status !== 'checked' || check.outcome === 'error')
      ? 'not_evaluated'
      : 'allowed';
  return {
    outcome,
    blockingDecision,
    decisions,
    checks,
    finalText,
    finalContent,
    matchesExpected:
      input.expected && outcome !== 'not_evaluated'
        ? (input.expected === 'block') === (outcome === 'blocked')
        : undefined,
  };
}
