import type { GuardrailCheck, GuardrailCheckPreparation } from '../../check-types.js';
import { segmentBufferLimits } from '../../output-buffering.js';
import { configuredGuardrailAction } from '../../rule-params.js';
import { validateGuardrailJson } from '../../schema-validation.js';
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
          (!!input.requestBody && outputSchema(input.requestBody) !== undefined)),
      async check(sample, services) {
        if (sample.direction !== 'output' || !sample.requestBody)
          return { status: 'not_evaluated', reason: 'missing_body' };
        const schema = outputSchema(sample.requestBody);
        if (schema === undefined) return { status: 'not_evaluated', reason: 'missing_schema' };
        if (!services.validateJsonSchema) {
          if (services.dryRun) return { status: 'not_evaluated', reason: 'missing_validator' };
          const decision = validateGuardrailJson({
            preparation: input,
            text: 'null',
            schema,
            location: { path: '' },
            validate: () => {
              throw new Error('missing_validator');
            },
          });
          return { status: 'checked', decisions: decision ? [decision] : [] };
        }
        const content = sample.content?.filter((item) => item.kind === 'text') ?? [
          { text: sample.candidate, location: { path: '' } },
        ];
        if (!content.length) return { status: 'not_evaluated', reason: 'missing_text' };
        const decisions = content.flatMap((item) => {
          const decision = validateGuardrailJson({
            preparation: input,
            text: item.text,
            schema,
            location: item.location,
            validate: services.validateJsonSchema!,
          });
          return decision ? [decision] : [];
        });
        return { status: 'checked', decisions };
      },
    },
  ];
}
function outputSchema(body: Record<string, unknown>): unknown {
  const responseFormat = isRecord(body.response_format) ? body.response_format : null;
  if (responseFormat?.type === 'json_schema')
    return isRecord(responseFormat.json_schema) ? responseFormat.json_schema.schema : undefined;
  const text = isRecord(body.text) ? body.text : null;
  const format = text && isRecord(text.format) ? text.format : null;
  if (format?.type === 'json_schema') return format.schema;
  const outputConfig = isRecord(body.output_config) ? body.output_config : null;
  const outputFormat = outputConfig && isRecord(outputConfig.format) ? outputConfig.format : null;
  return outputFormat?.type === 'json_schema' ? outputFormat.schema : undefined;
}
