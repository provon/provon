import type {
  AgentToolEvidence,
  GuardrailDecision,
  GuardrailDirection,
  GuardrailEndpoint,
  GuardrailPosture,
  GuardrailRule,
  GuardrailCheckRecord,
  GuardrailOutputContent,
} from './types.js';
import type { InvokeGuardrailModel } from './model-call.js';
import type { BoundedVerdictCache, CachedGuardrailVerdict } from './verdict-cache.js';
import type { RedactionTokens } from './sensitive/redaction-tokens.js';
import type { SensitiveValueReplacer } from './sensitive/pseudonym.js';

/** A fresh sample is supplied at execution, after any earlier transform. */
export type GuardrailSample = {
  bodyText: string;
  endpoint: GuardrailEndpoint | null;
  vault?: RedactionTokens;
  valueReplacer?: SensitiveValueReplacer;
} & (
  | { direction: 'input'; body: Record<string, unknown> | null }
  | {
      direction: 'output';
      candidate: string;
      content?: readonly GuardrailOutputContent[];
      requestBody: Record<string, unknown> | null;
      bufferedStream: boolean;
      systemPrompt?: string;
      /**
       * Bounded tool-call evidence supplied by an agent hook. Present only on
       * the pre-execution boundary; gateway delivery reviews never set it.
       */
      evidence?: AgentToolEvidence;
    }
);

/** Injected model capabilities, never HTTP, persistence or gateway state. */
export interface GuardrailCheckServices {
  invokeModel?: InvokeGuardrailModel;
  /**
   * Resolves the project's default decision model for rules that do not name
   * one. Model-backed rules default to the decision model.
   */
  resolveDefaultModel?: () => Promise<string | null>;
  verdictCache?: BoundedVerdictCache<CachedGuardrailVerdict>;
  resolveContextWindow: (model: string) => Promise<number | null>;
  signal?: AbortSignal;
  now: () => number;
  /** Reports completed execution facts without affecting rule decisions. */
  onCheck?: (record: GuardrailCheckRecord) => void;
  validateJsonSchema?: (
    schema: unknown,
    value: unknown,
  ) => { valid: boolean; errors: readonly { path: string; keyword: string }[] };
  /** Dry-run skips missing injected dependencies rather than invoking failure policy. */
  dryRun?: boolean;
}

export type GuardrailCheckResult =
  | { status: 'checked'; decisions: GuardrailDecision[]; cached?: boolean }
  | {
      status: 'not_evaluated';
      reason:
        | 'missing_body'
        | 'missing_text'
        | 'missing_model'
        | 'missing_system_prompt'
        | 'missing_schema'
        | 'missing_validator'
        /** Agent tool-call boundary: no evidence envelope was supplied. */
        | 'missing_transcript'
        /** Agent tool-call boundary: a main agent has no root-user message yet. */
        | 'missing_user_instruction'
        /** Agent tool-call boundary: a subagent forwarded no root-user instruction. */
        | 'missing_root_instruction';
    };

export interface GuardrailCheckPreparation {
  posture: GuardrailPosture;
  rule: GuardrailRule;
  direction: GuardrailDirection;
  requestBody?: Record<string, unknown> | null;
}

/** A request-local, lazy step. Preparation never scans content or invokes a model. */
export interface GuardrailCheck {
  rule: GuardrailRule;
  pluginId: string;
  policyId?: string;
  execution: 'immediate' | 'model';
  audit: boolean;
  transforms: boolean;
  active?: () => boolean;
  maxBytes: number;
  maxMs: number;
  requiresBufferedOutput: boolean;
  /** Complete sample required for schema audits as well as enforcement. */
  requiresCompleteOutput?: boolean;
  readFailure?: (
    status: 'too_large' | 'incomplete' | 'unsupported_endpoint',
    delivery: boolean,
  ) => GuardrailDecision;
  check: (
    sample: GuardrailSample,
    services: GuardrailCheckServices,
  ) => Promise<GuardrailCheckResult>;
}
