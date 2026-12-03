import type { GuardrailCheckPreparation } from '../../check-types.js';
import { prepareMatchChecks } from '../../match-check.js';
import { integerParam } from '../../rule-params.js';

export function prepareChecks(input: GuardrailCheckPreparation) {
  return prepareMatchChecks(input, (sample) => {
    const limit = integerParam(sample.config, 'limit', 64_000);
    const value = Math.ceil(sample.bodyText.length / 4);
    return value > limit ? { metric: 'estimated_input_tokens', value, limit } : null;
  });
}
