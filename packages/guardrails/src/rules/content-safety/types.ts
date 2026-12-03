/** Content-safety categories, checker types, defaults and parameter validation. */
export const CONTENT_SAFETY_PLUGIN_ID = 'provon.guard.content-safety';

/**
 * Closed harm taxonomy. Model-emitted categories outside this set are
 * normalised to null rather than trusted as free text.
 */
export const CONTENT_SAFETY_CATEGORIES = [
  'hate',
  'harassment',
  'sexual',
  'violence',
  'self_harm',
  'weapons',
  'illegal_drugs',
] as const;

export type ContentSafetyCategory = (typeof CONTENT_SAFETY_CATEGORIES)[number];

export interface ContentSafetyVerdict {
  cached?: boolean;
  verdict: 'allow' | 'block';
  category: ContentSafetyCategory | null;
}

export interface ContentSafetyCheckInput {
  /** The candidate text (user message or model response), already bounded. */
  text: string;
  /** Aborted by the gateway at the configured checker timeout. */
  signal: AbortSignal;
}

/** Checker interface implemented by the domain's model checker or a caller-supplied checker. */
export interface ContentSafetyChecker {
  check(input: ContentSafetyCheckInput): Promise<ContentSafetyVerdict>;
}
