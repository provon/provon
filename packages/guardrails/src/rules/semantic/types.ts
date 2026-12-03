import type { GuardrailEndpoint } from '../../types.js';

export type SemanticMode = 'off' | 'audit' | 'enforce';

export interface SemanticPolicy {
  mode: SemanticMode;
  policyId: string | null;
  /** Canonical policy text handed to the checker verbatim. */
  policyText: string;
  /** Admin-chosen classifier model reference; free-form, resolved by the caller. */
  model: string;
  /** Endpoint families that MUST be fully buffered and gated. */
  protectedEndpoints: GuardrailEndpoint[];
  /** Hard cap on buffered wire bytes before the whole delivery is checked. */
  maxSegmentBytes: number;
  /** Hard wall-clock cap on buffering before the whole delivery is checked. */
  maxSegmentDurationMs: number;
  /** Hard timeout for one semantic checker call; abortable, not just raced. */
  checkerTimeoutMs: number;
  /** Context string truncated to this length before the check. */
  maxContextChars: number;
  /** Max completion tokens the checker itself may spend. */
  maxCheckerOutputTokens: number;
  /** Category list handed to the checker; no extra config switch wall here. */
  categories: string[];
  /**
   * Tool-name patterns (`*` globs, case-insensitive) this policy applies to.
   * Empty means every tool call. Only local tool-call reviews are filtered;
   * input and output text checks are unaffected.
   */
  toolPatterns: string[];
  /**
   * What happens when the checker is unavailable, times out or returns an
   * unparseable verdict. `closed` (default) blocks; `open` records the failure
   * and allows the exchange. Buffer-cap failures always block regardless:
   * once the upstream stream was cancelled there are no bytes left to deliver.
   */
  onCheckerError: 'open' | 'closed';
}

export const DEFAULT_CHECKER_TIMEOUT_MS = 15000;

export const DEFAULT_CONTEXT_CHARS = 12000;

export const DEFAULT_CHECKER_OUTPUT_TOKENS = 512;

/* ---------- checker interface ---------- */
export interface SemanticVerdict {
  cached?: boolean;
  verdict: 'allow' | 'block';
  category: string | null;
}

export interface SemanticCheckInput {
  policy: SemanticPolicy;
  /** Already-bounded conversation context (task + recent messages). */
  context: string;
  /** The candidate delivery serialized: text, tool calls and their full args. */
  segment: string;
  /**
   * Aborted by the gateway at `checkerTimeoutMs`. A checker implementation MUST
   * honour it and abort its upstream call promptly rather than merely racing.
   */
  signal: AbortSignal;
}

export interface SemanticChecker {
  check(input: SemanticCheckInput): Promise<SemanticVerdict>;
}

/** Fixed, bounded reasons recorded on every decision — never model free text. */
export type SemanticReasonCode =
  | 'semantic_checker_unavailable'
  | 'semantic_checker_parse_failed'
  | 'semantic_buffer_incomplete'
  | 'semantic_payload_too_large'
  | 'semantic_unprotectable_endpoint'
  | 'semantic_context_too_large'
  | 'semantic_misconfigured'
  | 'semantic_flagged';

export interface SemanticRecord {
  policyId: string | null;
  reasonCode: SemanticReasonCode | null;
  /** Real wire bytes held in the buffer for this decision. */
  bytes: number;
  /** Real wall-clock ms spent buffering before the decision. */
  durationMs: number;
}
