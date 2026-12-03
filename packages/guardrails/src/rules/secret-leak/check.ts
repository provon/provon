import { matchSensitiveGuardrail } from '../../sensitive/evaluate.js';
import { prepareMatchChecks } from '../../match-check.js';
import type { GuardrailCheckPreparation } from '../../check-types.js';
export function prepareChecks(input: GuardrailCheckPreparation) {
  return prepareMatchChecks(input, (sample) => matchSensitiveGuardrail(sample, 'secret'));
}
