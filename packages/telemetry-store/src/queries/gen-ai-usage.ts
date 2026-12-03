export const GEN_AI_USAGE_TOKEN_SQL_COLUMNS = {
  inputTokens: 'input_tokens',
  outputTokens: 'output_tokens',
  reasoningOutputTokens: 'reasoning_output_tokens',
  cacheCreationInputTokens: 'cache_creation_input_tokens',
  cacheReadInputTokens: 'cache_read_input_tokens',
} as const;

// OTel defines input/output as aggregate usage. Reasoning and cache tokens are breakdowns,
// so they must not be added again when computing total token usage.
export const GEN_AI_USAGE_AGGREGATE_TOKEN_SQL_COLUMNS = [
  GEN_AI_USAGE_TOKEN_SQL_COLUMNS.inputTokens,
  GEN_AI_USAGE_TOKEN_SQL_COLUMNS.outputTokens,
] as const;

export type GenAIUsageTokenSqlColumn =
  (typeof GEN_AI_USAGE_TOKEN_SQL_COLUMNS)[keyof typeof GEN_AI_USAGE_TOKEN_SQL_COLUMNS];

export function sumGenAIUsageTokenSql(column: GenAIUsageTokenSqlColumn): string {
  return `COALESCE(SUM(${coalescedSql(column)}), 0)`;
}

export function otelTotalTokensSql(): string {
  return GEN_AI_USAGE_AGGREGATE_TOKEN_SQL_COLUMNS.map(coalescedSql).join(' + ');
}

export function sumOtelTotalTokensSql(): string {
  return `COALESCE(SUM(${otelTotalTokensSql()}), 0)`;
}

function coalescedSql(column: string): string {
  return `coalesce(${column}, 0)`;
}
