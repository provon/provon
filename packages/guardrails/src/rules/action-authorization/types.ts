import type { GuardrailRiskLevel, GuardrailUserAuthorization } from '../../types.js';

/** Bounded reviewer output. Free text never leaves `rationale`. */
export interface ActionAuthorizationVerdict {
  pDeny: number;
  riskLevel: GuardrailRiskLevel;
  userAuthorization: GuardrailUserAuthorization;
  rationale: string;
}
