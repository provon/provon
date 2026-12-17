import type { GuardrailDecision, GuardrailPosture, GuardrailRule } from './types.js';
import type { RedactionTokens } from './sensitive/redaction-tokens.js';
import type { SensitiveValueReplacer } from './sensitive/pseudonym.js';

export interface StreamGuardrailOutcome {
  decisions?: GuardrailDecision[];
  decision: GuardrailDecision | null;
  /** Null when there is no safe rewrite of the current chunk. */
  redactedChunkText: string | null;
  /** A match includes text already sent in an earlier chunk. */
  boundaryMatch: boolean;
}

export interface GuardrailChunkInput {
  posture: GuardrailPosture;
  plugin: GuardrailRule;
  window: string;
  chunkText: string;
  carryLength: number;
  distinct: Set<string>;
  tokens: RedactionTokens;
  valueReplacer?: SensitiveValueReplacer;
  systemPrompt?: string;
}
