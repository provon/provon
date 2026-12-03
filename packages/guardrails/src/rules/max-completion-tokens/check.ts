import { parseJsonRecord, boundedStableJson } from '../../json.js';
import { integerParam } from '../../rule-params.js';
import type { GuardrailMatch } from '../../types.js';
import type { GuardrailScanInput } from '../../scan-input.js';
import { prepareMatchChecks } from '../../match-check.js';
import type { GuardrailCheckPreparation } from '../../check-types.js';
export function matchMaxCompletionTokens(input: GuardrailScanInput): GuardrailMatch | null {
  const body = input.body ?? parseJsonRecord(input.bodyText);
  if (!body) return null;
  const key =
    typeof body.max_completion_tokens === 'number' ? 'max_completion_tokens' : 'max_tokens';
  const value = body[key];
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  const limit = integerParam(input.config, 'limit', 8192);
  if (value <= limit) return null;
  if (input.action !== 'transform') return { metric: key, value, limit };

  const replacementBodyText = boundedStableJson({ ...body, [key]: limit });
  return {
    metric: key,
    value,
    limit,
    ...(replacementBodyText
      ? {
          replacementBodyText,
          evidence: { 'provon.guard.applied': limit },
        }
      : {}),
  };
}

export function prepareChecks(input: GuardrailCheckPreparation) {
  return prepareMatchChecks(input, matchMaxCompletionTokens);
}
