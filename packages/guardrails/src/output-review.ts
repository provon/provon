import { guardrailCheckRecord } from './check-record.js';
import { supportsGuardrailDirection } from './catalog.js';
import { compareGuardrailRules } from './evaluation-order.js';
import { guardrailBufferFailure } from './decision.js';
import { segmentBufferLimits } from './output-buffering.js';
import { prepareGuardrailChecks } from './checks.js';
import type { GuardrailCheck, GuardrailCheckServices, GuardrailSample } from './check-types.js';
import type {
  AgentToolEvidence,
  GuardrailEndpoint,
  GuardrailConfig,
  GuardrailDecision,
  GuardrailRule,
  GuardrailOutputContent,
} from './types.js';
import type { SensitiveValueReplacer } from './sensitive/pseudonym.js';
import type { RedactionTokens } from './sensitive/redaction-tokens.js';

export type OutputGuardrailCheck = GuardrailCheck;

/** Aggregate rule-owned checks and delivery requirements without reading policy/checker details. */
export function prepareOutputGuardrails(
  config: GuardrailConfig,
  rules: readonly GuardrailRule[],
  requestBody?: Record<string, unknown> | null,
) {
  if (config.mode === 'off')
    return {
      checks: [] as OutputGuardrailCheck[],
      buffered: false,
      streamRules: [] as GuardrailRule[],
    };
  const applicable = rules
    .filter((rule) => supportsGuardrailDirection(rule, 'output'))
    .sort(compareGuardrailRules);
  const bounds = segmentBufferLimits(applicable);
  const checks = applicable
    .flatMap((rule) =>
      prepareGuardrailChecks({ mode: config.mode, rule, direction: 'output', requestBody }),
    )
    .map((check) => (check.execution === 'immediate' ? { ...check, ...bounds } : check));
  return {
    checks,
    buffered: checks.some((check) => check.requiresBufferedOutput),
    streamRules: applicable.filter((rule) =>
      checks.some(
        (check) =>
          check.rule === rule &&
          check.execution === 'immediate' &&
          !check.requiresCompleteOutput &&
          !check.requiresBufferedOutput,
      ),
    ),
  };
}

export function outputGuardrailReadFailure(
  checks: readonly OutputGuardrailCheck[],
  status: 'too_large' | 'incomplete' | 'unsupported_endpoint',
  delivery: boolean,
): GuardrailDecision {
  const check = checks.find((check) => !check.audit) ?? checks[0];
  if (!check) throw new Error('output guardrail read failure requires an applicable check');
  return (
    check.readFailure?.(status, delivery) ??
    guardrailBufferFailure(check.pluginId, status, !delivery)
  );
}

export interface OutputGuardrailReviewInput extends GuardrailCheckServices {
  config: GuardrailConfig;
  checks: readonly OutputGuardrailCheck[];
  bodyText: string;
  candidate: string;
  content?: readonly GuardrailOutputContent[];
  requestBody: Record<string, unknown> | null;
  endpoint: GuardrailEndpoint | null;
  bufferedStream: boolean;
  vault?: RedactionTokens;
  valueReplacer?: SensitiveValueReplacer;
  systemPrompt?: string;
  /** Agent-hook only: the envelope reviewed by the authorization rule. */
  evidence?: AgentToolEvidence;
}

/** Audit model work is detached; blocking and transformations retain the configured order. */
export async function reviewOutputGuardrails(input: OutputGuardrailReviewInput): Promise<{
  decisions: GuardrailDecision[];
  blockingDecision: GuardrailDecision | null;
  bodyText: string;
  observations: Promise<GuardrailDecision[]>[];
  content?: readonly GuardrailOutputContent[];
}> {
  const services: GuardrailCheckServices = {
    invokeModel: input.invokeModel,
    resolveDefaultModel: input.resolveDefaultModel,
    verdictCache: input.verdictCache,
    resolveContextWindow: input.resolveContextWindow,
    signal: input.signal,
    now: input.now,
    validateJsonSchema: input.validateJsonSchema,
    dryRun: input.dryRun,
  };
  let sample: GuardrailSample & { direction: 'output' } = {
    direction: 'output',
    bodyText: input.bodyText,
    candidate: input.candidate,
    content: input.content,
    requestBody: input.requestBody,
    endpoint: input.endpoint,
    bufferedStream: input.bufferedStream,
    vault: input.vault,
    valueReplacer: input.valueReplacer,
    systemPrompt: input.systemPrompt,
    evidence: input.evidence,
  };
  const decisions: GuardrailDecision[] = [];
  const observations: Promise<GuardrailDecision[]>[] = [];
  for (const check of input.checks) {
    if (check.active && !check.active()) continue;
    const reviewed = sample;
    const run = async () => {
      const startedAtMs = services.now();
      let result;
      try {
        result = await check.check(reviewed, services);
      } catch (error) {
        input.onCheck?.(guardrailCheckRecord(check, reviewed, null, startedAtMs, services.now()));
        throw error;
      }
      const found = result.status === 'checked' ? result.decisions : [];
      const projected = found.map(
        (decision): GuardrailDecision =>
          input.bufferedStream && decision.action === 'transform'
            ? {
                ...decision,
                action: 'block',
                evidence: {
                  ...decision.evidence,
                  'provon.guard.buffered_redaction': 'upgraded_to_block',
                },
              }
            : decision,
      );
      input.onCheck?.(
        guardrailCheckRecord(
          check,
          reviewed,
          result.status === 'checked' ? { ...result, decisions: projected } : result,
          startedAtMs,
          services.now(),
        ),
      );
      return projected;
    };
    if (check.execution === 'model' && check.audit) {
      observations.push(run());
      continue;
    }
    for (const decision of await run()) {
      decisions.push(decision);
      if (decision.action === 'block')
        return {
          decisions,
          blockingDecision: decision,
          bodyText: sample.bodyText,
          content: sample.content,
          observations,
        };
      if (decision.action === 'transform' && decision.replacementContent && sample.content) {
        const replacement = decision.replacementContent;
        const content: GuardrailOutputContent[] = sample.content.map((item) =>
          item.location.path === replacement.path ? { ...item, text: replacement.text } : item,
        );
        sample = {
          ...sample,
          content,
          candidate: JSON.stringify({
            text: content
              .filter((item) => item.kind === 'text')
              .map((item) => item.text)
              .join('\n'),
            tool_calls: content
              .filter((item) => item.kind === 'tool_arguments')
              .map((item) => ({ name: item.toolName, arguments: item.text })),
          }),
        };
      } else if (
        !sample.content &&
        decision.action === 'transform' &&
        decision.replacementBodyText !== undefined
      ) {
        sample = {
          ...sample,
          bodyText: decision.replacementBodyText,
          candidate: decision.replacementBodyText,
        };
      }
    }
  }
  return {
    decisions,
    blockingDecision: null,
    bodyText: sample.bodyText,
    content: sample.content,
    observations,
  };
}
