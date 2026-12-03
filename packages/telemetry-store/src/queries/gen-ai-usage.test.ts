import { describe, expect, it } from 'vitest';
import {
  GEN_AI_USAGE_TOKEN_SQL_COLUMNS,
  otelTotalTokensSql,
  sumGenAIUsageTokenSql,
  sumOtelTotalTokensSql,
} from './gen-ai-usage.js';

describe('GenAI usage query expressions', () => {
  it('computes OTel total tokens from aggregate input and output columns only', () => {
    expect(otelTotalTokensSql()).toBe('coalesce(input_tokens, 0) + coalesce(output_tokens, 0)');
    expect(sumOtelTotalTokensSql()).toBe(
      'COALESCE(SUM(coalesce(input_tokens, 0) + coalesce(output_tokens, 0)), 0)',
    );
  });

  it('can sum aggregate and breakdown token columns independently', () => {
    expect(sumGenAIUsageTokenSql(GEN_AI_USAGE_TOKEN_SQL_COLUMNS.inputTokens)).toBe(
      'COALESCE(SUM(coalesce(input_tokens, 0)), 0)',
    );
    expect(sumGenAIUsageTokenSql(GEN_AI_USAGE_TOKEN_SQL_COLUMNS.cacheReadInputTokens)).toBe(
      'COALESCE(SUM(coalesce(cache_read_input_tokens, 0)), 0)',
    );
  });
});
