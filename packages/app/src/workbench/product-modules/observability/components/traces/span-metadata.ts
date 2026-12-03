import type { OTelSpan } from '@provon/telemetry-schema';

const PRESENTED_CONTENT_ATTRIBUTE_KEYS = new Set([
  'gen_ai.tool.call.arguments',
  'gen_ai.retrieval.query.text',
  'gen_ai.input.messages',
  'gen_ai.request.prompt',
  'gen_ai.prompt',
  'input',
  'prompt',
  'llm.input',
  'gen_ai.system_instructions',
  'gen_ai.tool.definitions',
  'gen_ai.tool.call.result',
  'gen_ai.retrieval.documents',
  'gen_ai.output.messages',
  'gen_ai.response.completion',
  'gen_ai.completion',
  'output',
  'completion',
  'response',
  'llm.output',
]);

export interface FormattedMetadataField {
  path: string;
  value: unknown;
}

export function metadataFromSpan(span: OTelSpan | null): Record<string, unknown> {
  if (!span) return {};

  const { attributes, gen_ai: _genAI, user: _user, ...metadata } = span;
  return {
    ...metadata,
    attributes: Object.fromEntries(
      Object.entries(attributes).filter(([key]) => !PRESENTED_CONTENT_ATTRIBUTE_KEYS.has(key)),
    ),
  };
}

export function formattedMetadataFields(value: unknown, parentPath = ''): FormattedMetadataField[] {
  if (Array.isArray(value)) {
    if (value.length === 0) return [{ path: parentPath, value }];
    return value.flatMap((item, index) => formattedMetadataFields(item, `${parentPath}[${index}]`));
  }

  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return [{ path: parentPath, value }];
    return entries.flatMap(([key, nested]) =>
      formattedMetadataFields(nested, parentPath ? `${parentPath}.${key}` : key),
    );
  }

  return [{ path: parentPath, value }];
}
