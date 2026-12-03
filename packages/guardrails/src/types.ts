import type { AttributeValue } from '@provon/telemetry-schema';

export type GuardrailMode = 'off' | 'audit' | 'enforce';

export const GUARDRAIL_ACTIONS = ['audit', 'block', 'transform'] as const;

export type GuardrailAction = (typeof GUARDRAIL_ACTIONS)[number];

export interface GuardrailConfig {
  mode: GuardrailMode;
  /** Opt-in: run model-based input checks in parallel with the upstream call. */
  parallelChecks?: boolean;
}

export type GuardrailDirection = 'input' | 'output';

/**
 * The outcome of one guardrail plugin for one exchange. This is the vocabulary
 * every guardrail producer reports in — the deterministic evaluator and the
 * semantic gate both build it — so it lives with the domain types rather than
 * with any single producer.
 */
export interface GuardrailLocation {
  /** RFC 6901 pointer into decoded JSON. Empty denotes plain text. */
  path: string;
  start?: number;
  end?: number;
}

export interface GuardrailOutputContent {
  text: string;
  kind: 'text' | 'tool_arguments';
  location: GuardrailLocation;
  toolName?: string;
  toolId?: string;
}

/** Bounded execution facts, never inspected text or replacement values. */
export interface GuardrailCheckRecord {
  pluginId: string;
  policyId?: string;
  direction: GuardrailDirection;
  execution: 'immediate' | 'model';
  status: 'checked' | 'not_evaluated' | 'error';
  outcome: 'pass' | 'match' | 'error' | null;
  reason?: string;
  startedAtMs: number;
  durationMs: number;
  cached?: boolean;
  action?: GuardrailAction;
  wouldAction?: GuardrailAction;
  location?: GuardrailLocation;
}

export interface GuardrailDecision {
  location?: GuardrailLocation;
  pluginId: string;
  action: GuardrailAction;
  wouldAction?: GuardrailAction;
  direction: GuardrailDirection;
  category?: string;
  metric?: string;
  value?: number;
  limit?: number;
  evidence?: Record<string, AttributeValue>;
  replacementBodyText?: string;
  replacementContent?: { path: string; text: string };
}

export interface GuardrailMatch {
  location?: GuardrailLocation;
  metric: string;
  value: number;
  limit: number;
  category?: string;
  evidence?: Record<string, AttributeValue>;
  replacementBodyText?: string;
}

/** One configured guardrail, independent of gateway pipeline hooks. */
export interface GuardrailRule {
  id: string;
  enabled: boolean;
  /** Optional advanced override; omitted rules use the engine evaluation order. */
  priority?: number;
  config?: Record<string, unknown>;
}

/** The real gateway response endpoints this protection can reassemble. */
export type GuardrailEndpoint = 'chat-completions' | 'responses' | 'messages';

export const GUARDRAIL_ENDPOINTS: readonly GuardrailEndpoint[] = [
  'chat-completions',
  'responses',
  'messages',
];
