import { matchWordListGuardrail } from './match.js';
import { prepareMatchChecks } from '../../match-check.js';
import type { GuardrailCheckPreparation } from '../../check-types.js';
export function prepareChecks(input: GuardrailCheckPreparation) {
  return prepareMatchChecks(input, matchWordListGuardrail);
}
