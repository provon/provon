import {
  DEFAULT_GUARDRAIL_SEGMENT_BYTES,
  DEFAULT_GUARDRAIL_SEGMENT_MS,
} from '../../output-buffering.js';

export const DEFAULT_CONTENT_SAFETY_TIMEOUT_MS = 15000;

export const DEFAULT_CONTENT_SAFETY_OUTPUT_TOKENS = 128;

/** Write-time validation shared by the JSON settings path and management forms. */
export function assertContentSafetyParams(params: Record<string, unknown> | undefined): void {
  if (params?.model !== undefined && typeof params.model !== 'string') {
    throw new Error('content-safety guardrail model must be a string');
  }
  if (
    params?.onCheckerError !== undefined &&
    params.onCheckerError !== 'open' &&
    params.onCheckerError !== 'closed'
  ) {
    throw new Error("content-safety guardrail onCheckerError must be 'open' or 'closed'");
  }
  if (
    params?.checkerTimeoutMs !== undefined &&
    (typeof params.checkerTimeoutMs !== 'number' || params.checkerTimeoutMs <= 0)
  ) {
    throw new Error('content-safety guardrail checkerTimeoutMs must be a positive number');
  }
  if (params?.caching !== undefined && typeof params.caching !== 'boolean') {
    throw new Error('content-safety guardrail caching must be a boolean');
  }
}

export interface ContentSafetySettings {
  action: 'audit' | 'block';
  model: string | null;
  checkerTimeoutMs: number;
  maxCheckerOutputTokens: number;
  maxSegmentBytes: number;
  maxSegmentDurationMs: number;
  failOpen: boolean;
  caching: boolean;
}

export function resolveContentSafetySettings(
  config: Record<string, unknown> | undefined,
): ContentSafetySettings {
  const positiveInteger = (key: string, fallback: number): number =>
    typeof config?.[key] === 'number' &&
    Number.isInteger(config[key]) &&
    (config[key] as number) > 0
      ? (config[key] as number)
      : fallback;
  return {
    action: config?.action === 'audit' ? 'audit' : 'block',
    model: typeof config?.model === 'string' && config.model.trim() ? config.model.trim() : null,
    checkerTimeoutMs: positiveInteger('checkerTimeoutMs', DEFAULT_CONTENT_SAFETY_TIMEOUT_MS),
    maxCheckerOutputTokens: positiveInteger(
      'maxCheckerOutputTokens',
      DEFAULT_CONTENT_SAFETY_OUTPUT_TOKENS,
    ),
    maxSegmentBytes: positiveInteger('maxSegmentBytes', DEFAULT_GUARDRAIL_SEGMENT_BYTES),
    maxSegmentDurationMs: positiveInteger('maxSegmentDurationMs', DEFAULT_GUARDRAIL_SEGMENT_MS),
    failOpen: config?.onCheckerError === 'open',
    caching: config?.caching !== false,
  };
}
