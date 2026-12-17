import type { GuardrailCheck, GuardrailCheckPreparation } from '../../check-types.js';
import { segmentBufferLimits } from '../../output-buffering.js';
import { configuredGuardrailAction } from '../../rule-params.js';
import { guardrailDecision } from '../../decision.js';
import { validateGuardrailJson } from '../../schema-validation.js';
import type { GuardrailDecision } from '../../types.js';
import { isRecord } from '../../json.js';

export function prepareChecks(input: GuardrailCheckPreparation): GuardrailCheck[] {
  const audit =
    input.posture === 'audit' || configuredGuardrailAction(input.rule.config) === 'audit';
  return [
    {
      rule: input.rule,
      pluginId: input.rule.id,
      execution: 'immediate',
      audit,
      transforms: false,
      requiresCompleteOutput: true,
      ...segmentBufferLimits([input.rule]),
      requiresBufferedOutput:
        !audit &&
        (input.requestBody === undefined ||
          (!!input.requestBody && toolSchemas(input.requestBody).size > 0)),
      async check(sample, services) {
        if (sample.direction !== 'output' || !sample.requestBody)
          return { status: 'not_evaluated', reason: 'missing_body' };
        const schemas = toolSchemas(sample.requestBody);
        if (!schemas.size) return { status: 'not_evaluated', reason: 'missing_schema' };
        const tools = sample.content?.filter((item) => item.kind === 'tool_arguments') ?? [];
        if (!tools.length) return { status: 'not_evaluated', reason: 'missing_text' };
        if (!services.validateJsonSchema && services.dryRun)
          return { status: 'not_evaluated', reason: 'missing_validator' };
        const validate =
          services.validateJsonSchema ??
          (() => {
            throw new Error('missing_validator');
          });
        const decisions = tools.flatMap<GuardrailDecision>((item) => {
          const schema = item.toolName ? schemas.get(item.toolName) : undefined;
          if (schema === undefined)
            return [
              {
                ...guardrailDecision({
                  pluginId: input.rule.id,
                  posture: audit ? 'audit' : 'enforce',
                  action: configuredGuardrailAction(input.rule.config),
                  direction: 'output',
                  category: 'invalid_tool_arguments',
                }),
                location: item.location,
                evidence: { 'provon.guard.schema.reason': 'unknown_tool' },
              },
            ];
          const decision = validateGuardrailJson({
            preparation: input,
            text: item.text,
            schema,
            location: item.location,
            validate,
          });
          return decision ? [{ ...decision, category: 'invalid_tool_arguments' }] : [];
        });
        return { status: 'checked', decisions };
      },
    },
  ];
}
function toolSchemas(body: Record<string, unknown>): Map<string, unknown> {
  const schemas = new Map<string, unknown>();
  for (const tool of Array.isArray(body.tools) ? body.tools : []) {
    if (!isRecord(tool)) continue;
    const fn = isRecord(tool.function) ? tool.function : tool;
    if (typeof fn.name !== 'string') continue;
    const schema = fn.parameters ?? fn.input_schema;
    if (schema !== undefined) schemas.set(fn.name, schema);
  }
  return schemas;
}
