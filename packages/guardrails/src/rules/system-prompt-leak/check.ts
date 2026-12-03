import { matchSystemPromptLeakage } from './match.js';
import { prepareMatchChecks } from '../../match-check.js';
import type { GuardrailCheck, GuardrailCheckPreparation } from '../../check-types.js';
export function prepareChecks(input: GuardrailCheckPreparation): GuardrailCheck[] {
  return prepareMatchChecks(input, matchSystemPromptLeakage).map((step) => ({
    ...step,
    async check(sample, services) {
      if (sample.direction !== 'output' || !sample.systemPrompt)
        return { status: 'not_evaluated', reason: 'missing_system_prompt' };
      return step.check(sample, services);
    },
  }));
}
