import type { GatewayUsage, NormalizedTokenUsage } from './types.js';

/** GatewayUsage uses inclusive OpenAI totals; reported segments are exclusive. */
export function normalizeGatewayTokenUsage(
  usage: GatewayUsage | undefined,
): NormalizedTokenUsage | null {
  if (usage?.inputTokens == null || usage.outputTokens == null) return null;
  const input = count(usage.inputTokens);
  const output = count(usage.outputTokens);
  const cacheRead = count(usage.cacheReadInputTokens ?? 0);
  const cacheWrite = count(usage.cacheCreationInputTokens ?? 0);
  const reasoning = count(usage.reasoningOutputTokens ?? 0);
  if (cacheRead + cacheWrite > input || reasoning > output)
    throw new Error('Usage details exceed inclusive totals');
  return {
    input: input - cacheRead - cacheWrite,
    cacheRead,
    cacheWrite,
    output: output - reasoning,
    reasoning,
  };
}

export function gatewayUsageFromTokenSegments(segments: NormalizedTokenUsage): GatewayUsage {
  const input = count(segments.input),
    cacheRead = count(segments.cacheRead),
    cacheWrite = count(segments.cacheWrite);
  const output = count(segments.output),
    reasoning = count(segments.reasoning);
  return {
    inputTokens: input + cacheRead + cacheWrite,
    outputTokens: output + reasoning,
    cacheReadInputTokens: cacheRead,
    cacheCreationInputTokens: cacheWrite,
    reasoningOutputTokens: reasoning,
  };
}

function count(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error('Usage must be non-negative safe integers');
  return value;
}
