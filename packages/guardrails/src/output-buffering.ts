import { supportsGuardrailDirection } from './catalog.js';
import type { GuardrailRule, GuardrailConfig } from './types.js';
import { integerParam } from './rule-params.js';

/** Default bounds for the buffered segment, aligned with the semantic gate. */
export const DEFAULT_GUARDRAIL_SEGMENT_BYTES = 262144;

export const DEFAULT_GUARDRAIL_SEGMENT_MS = 30000;

/**
 * Whether any output rule opts into segment buffering. Only enforce mode takes
 * the buffering path: audit never gates delivery, so buffering would add
 * latency without buying anything the chunk scanner does not already record.
 */
export function usesSegmentOutputBuffering(input: {
  config: GuardrailConfig | null | undefined;
  plugins: readonly GuardrailRule[];
}): boolean {
  if (!input.config || input.config.mode !== 'enforce') return false;
  return input.plugins.some(
    (plugin) =>
      supportsGuardrailDirection(plugin, 'output') && plugin.config?.streamMode === 'segment',
  );
}

export function segmentBufferLimits(plugins: readonly GuardrailRule[]): {
  maxBytes: number;
  maxMs: number;
} {
  let maxBytes = DEFAULT_GUARDRAIL_SEGMENT_BYTES;
  let maxMs = DEFAULT_GUARDRAIL_SEGMENT_MS;
  for (const plugin of plugins) {
    const config = plugin.config;
    if (!config || config.streamMode !== 'segment') continue;
    const bytes = integerParam(config, 'maxSegmentBytes', DEFAULT_GUARDRAIL_SEGMENT_BYTES);
    const ms = integerParam(config, 'maxSegmentDurationMs', DEFAULT_GUARDRAIL_SEGMENT_MS);
    // The tightest configured bound wins: one rule's cap must not loosen another's.
    maxBytes = Math.min(maxBytes, bytes);
    maxMs = Math.min(maxMs, ms);
  }
  return { maxBytes, maxMs };
}
