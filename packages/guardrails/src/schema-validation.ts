import { guardrailDecision } from './decision.js';
import type { GuardrailCheckServices } from './check-types.js';
import type { GuardrailCheckPreparation } from './check-types.js';
import type { GuardrailDecision, GuardrailLocation } from './types.js';
import { configuredGuardrailAction } from './rule-params.js';

/** One complete JSON value against one declared schema. No coercion, fixes or retries. */
export function validateGuardrailJson(input: {
  preparation: GuardrailCheckPreparation;
  text: string;
  schema: unknown;
  location: GuardrailLocation;
  validate: NonNullable<GuardrailCheckServices['validateJsonSchema']>;
}): GuardrailDecision | null {
  const failure = (reason: string, path = '', keyword?: string): GuardrailDecision => ({
    ...guardrailDecision({
      pluginId: input.preparation.rule.id,
      mode: input.preparation.mode === 'enforce' ? 'enforce' : 'audit',
      action: configuredGuardrailAction(input.preparation.rule.config),
      direction: 'output',
      category: 'invalid_json',
    }),
    location: { path: input.location.path + path },
    evidence: {
      'provon.guard.schema.reason': reason,
      ...(keyword ? { 'provon.guard.schema.keyword': keyword } : {}),
    },
  });
  let value: unknown;
  try {
    value = JSON.parse(input.text);
  } catch {
    return failure('json_parse_failed');
  }
  try {
    const result = input.validate(input.schema, value);
    if (result.valid) return null;
    const first = result.errors[0];
    return failure('schema_validation_failed', first?.path, first?.keyword);
  } catch {
    return failure('schema_unavailable');
  }
}
