export interface OTelAggregateTokenUsage {
  input_tokens?: number | null;
  output_tokens?: number | null;
}

export function totalTokensFromOtelUsage(usage: OTelAggregateTokenUsage): number {
  return tokenCount(usage.input_tokens) + tokenCount(usage.output_tokens);
}

function tokenCount(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
