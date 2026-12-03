import { normalizeSemanticGuardrailPolicies, SemanticGuardrailConfigError } from './policy.js';
import {
  evaluateSemanticPolicy,
  semanticPolicyDecision,
  semanticGuardrailDecision,
} from './policy-check.js';
import { SemanticModelChecker } from './model-checker.js';
import { CachingSemanticChecker } from './cached-checker.js';
import type { SemanticPolicy } from './types.js';
import type { GuardrailCheck, GuardrailCheckPreparation } from '../../check-types.js';
import { segmentBufferLimits } from '../../output-buffering.js';
import { guardrailBufferFailure } from '../../decision.js';
import { defaultCheckerModel } from '../../model-call.js';
import { wildcardMatch } from '../../wildcard-match.js';
import type { GuardrailSample } from '../../check-types.js';

/** Expand policies without scanning a sample or starting model work. */
export function prepareChecks(input: GuardrailCheckPreparation): GuardrailCheck[] {
  let policies;
  try {
    policies = normalizeSemanticGuardrailPolicies({
      mode: input.mode,
      config: input.rule.config,
    }).filter((policy) => policy.directions.includes(input.direction));
  } catch (error) {
    const decision = semanticGuardrailDecision({
      record: {
        policyId: null,
        reasonCode:
          error instanceof SemanticGuardrailConfigError
            ? 'semantic_misconfigured'
            : 'semantic_checker_unavailable',
        bytes: 0,
        durationMs: 0,
      },
      configuredAction: 'block',
      mode: input.mode === 'enforce' ? 'enforce' : 'audit',
      direction: input.direction,
    });
    return [
      {
        rule: input.rule,
        pluginId: input.rule.id,
        execution: 'immediate',
        audit: input.mode !== 'enforce',
        transforms: false,
        ...segmentBufferLimits([input.rule]),
        requiresBufferedOutput: input.mode === 'enforce',
        check: async () => ({ status: 'checked', decisions: [decision] }),
      },
    ];
  }
  return policies.map(
    (policy): GuardrailCheck => ({
      rule: input.rule,
      pluginId: input.rule.id,
      policyId: policy.policyId ?? undefined,
      execution: 'model',
      audit: policy.mode === 'audit',
      transforms: false,
      maxBytes: policy.maxSegmentBytes,
      maxMs: policy.maxSegmentDurationMs,
      requiresBufferedOutput: policy.mode === 'enforce',
      readFailure: (status, delivery) =>
        status === 'unsupported_endpoint'
          ? semanticPolicyDecision(policy, 'output', 'semantic_unprotectable_endpoint', 0, 0)
          : guardrailBufferFailure(input.rule.id, status, !delivery),
      async check(sample, services) {
        // Preparation has no sample, so tool scoping runs here before model
        // resolution: a non-matching tool call never triggers a checker call.
        if (!policyAppliesToToolCalls(policy, sample)) return { status: 'checked', decisions: [] };
        const model = policy.model || (await defaultCheckerModel(services)) || '';
        if (services.dryRun && (!services.invokeModel || !model))
          return { status: 'not_evaluated', reason: 'missing_model' };
        const effectivePolicy = model === policy.model ? policy : { ...policy, model };
        const started = services.now();
        try {
          const checker = services.invokeModel
            ? new CachingSemanticChecker(
                new SemanticModelChecker({ invokeModel: services.invokeModel }),
                !services.dryRun && input.rule.config?.caching !== false,
                sample.direction,
                services.verdictCache,
              )
            : null;
          const timeout = AbortSignal.timeout(policy.checkerTimeoutMs);
          let cached = false;
          const decision = await evaluateSemanticPolicy({
            policy: effectivePolicy,
            direction: sample.direction,
            endpoint: sample.endpoint,
            requiresEndpoint: !isToolCallReview(sample),
            body: sample.direction === 'input' ? sample.body : sample.requestBody,
            segment: sample.direction === 'input' ? sample.bodyText : sample.candidate,
            checker,
            contextWindow: await services.resolveContextWindow(effectivePolicy.model),
            signal: services.signal ? AbortSignal.any([services.signal, timeout]) : timeout,
            now: services.now,
            onVerdict: (value) => {
              cached = value;
            },
          });
          return { status: 'checked', decisions: decision ? [decision] : [], cached };
        } catch {
          const failure = semanticPolicyDecision(
            policy,
            sample.direction,
            'semantic_checker_unavailable',
            0,
            services.now() - started,
          );
          return {
            status: 'checked',
            decisions: [
              policy.onCheckerError === 'open'
                ? {
                    ...failure,
                    action: 'audit',
                    wouldAction: policy.configuredAction === 'block' ? 'block' : undefined,
                  }
                : failure,
            ],
          };
        }
      },
    }),
  );
}

/** A local tool-call review has no response endpoint; the caller selected the rule. */
function isToolCallReview(
  sample: GuardrailSample,
): sample is Extract<GuardrailSample, { direction: 'output' }> {
  return (
    sample.direction === 'output' &&
    sample.endpoint === null &&
    (sample.content ?? []).some((item) => item.kind === 'tool_arguments')
  );
}

/**
 * Tool patterns scope only local tool-call reviews (direction=output,
 * endpoint=null, content carries tool arguments). Text samples, Gateway
 * responses and samples without tool arguments keep their original
 * direction-only behavior. With patterns configured, at least one pending tool
 * name must match one pattern.
 */
function policyAppliesToToolCalls(policy: SemanticPolicy, sample: GuardrailSample): boolean {
  if (policy.toolPatterns.length === 0 || !isToolCallReview(sample)) return true;
  const toolCalls = (sample.content ?? []).filter((item) => item.kind === 'tool_arguments');
  return toolCalls.some((call) => {
    const name = call.toolName;
    return (
      typeof name === 'string' &&
      name.length > 0 &&
      policy.toolPatterns.some((pattern) => wildcardMatch(pattern, name))
    );
  });
}
