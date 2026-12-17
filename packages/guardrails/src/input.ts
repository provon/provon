import { supportsGuardrailDirection } from './catalog.js';
import { compareGuardrailRules } from './evaluation-order.js';
import type {
  GuardrailDecision,
  GuardrailRule,
  GuardrailEndpoint,
  GuardrailPosture,
} from './types.js';
import { guardrailCheckRecord } from './check-record.js';
import { parseJsonRecord } from './json.js';
import { prepareGuardrailChecks } from './checks.js';
import type { GuardrailCheckServices, GuardrailSample } from './check-types.js';
import type { RedactionTokens } from './sensitive/redaction-tokens.js';
import type { SensitiveValueReplacer } from './sensitive/pseudonym.js';

export interface InputGuardrailResult {
  decisions: GuardrailDecision[];
  blockingDecision: GuardrailDecision | null;
  bodyText: string;
  observations: Promise<GuardrailDecision[]>[];
}
export interface InputGuardrailEvaluation extends InputGuardrailResult {
  gate: Promise<InputGuardrailResult> | null;
}
export interface InputGuardrailInput extends GuardrailCheckServices {
  /** Production paths omit this and run `enforce`; the dry-run panel may pass `audit`. */
  posture?: GuardrailPosture;
  rules: readonly GuardrailRule[];
  bodyText: string;
  body: Record<string, unknown> | null;
  endpoint: GuardrailEndpoint | null;
  vault?: RedactionTokens;
  valueReplacer?: SensitiveValueReplacer;
  parallelChecks?: boolean;
}

/** Owns ordering, transformed samples, audit observations and the blocking gate, not rule behavior. */
export async function evaluateInputGuardrails(
  input: InputGuardrailInput,
): Promise<InputGuardrailEvaluation> {
  const posture = input.posture ?? 'enforce';
  const rules = input.rules
    .filter((rule) => supportsGuardrailDirection(rule, 'input'))
    .sort(compareGuardrailRules);
  const checks = rules.flatMap((rule) =>
    prepareGuardrailChecks({ posture, rule, direction: 'input' }),
  );
  const mayRunInParallel =
    input.parallelChecks === true && !checks.some((check) => check.transforms);
  const services: GuardrailCheckServices = {
    invokeModel: input.invokeModel,
    resolveDefaultModel: input.resolveDefaultModel,
    verdictCache: input.verdictCache,
    resolveContextWindow: input.resolveContextWindow,
    signal: input.signal,
    now: input.now,
    dryRun: input.dryRun,
    validateJsonSchema: input.validateJsonSchema,
  };
  let sample: GuardrailSample & { direction: 'input' } = {
    direction: 'input',
    bodyText: input.bodyText,
    body: input.body,
    endpoint: input.endpoint,
    vault: input.vault,
    valueReplacer: input.valueReplacer,
  };
  const decisions: GuardrailDecision[] = [];
  const observations: Promise<GuardrailDecision[]>[] = [];
  const deferred: (() => Promise<GuardrailDecision[]>)[] = [];
  for (const check of checks) {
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
      input.onCheck?.(guardrailCheckRecord(check, reviewed, result, startedAtMs, services.now()));
      return result.status === 'checked' ? result.decisions : [];
    };
    if (check.execution === 'model' && check.audit) {
      observations.push(run());
      continue;
    }
    if (check.execution === 'model' && mayRunInParallel) {
      deferred.push(run);
      continue;
    }
    for (const decision of await run()) {
      decisions.push(decision);
      if (decision.action === 'block')
        return {
          decisions,
          blockingDecision: decision,
          bodyText: sample.bodyText,
          observations,
          gate: null,
        };
      if (decision.action === 'transform' && decision.replacementBodyText !== undefined) {
        sample = {
          ...sample,
          bodyText: decision.replacementBodyText,
          body: parseJsonRecord(decision.replacementBodyText),
        };
      }
    }
  }
  const bodyText = sample.bodyText;
  const gate = deferred.length
    ? (async (): Promise<InputGuardrailResult> => {
        const decisions: GuardrailDecision[] = [];
        for (const run of deferred) {
          const found = await run();
          decisions.push(...found);
          const blockingDecision = found.find((decision) => decision.action === 'block');
          if (blockingDecision) return { decisions, blockingDecision, bodyText, observations: [] };
        }
        return { decisions, blockingDecision: null, bodyText, observations: [] };
      })()
    : null;
  return { decisions, blockingDecision: null, bodyText, observations, gate };
}
