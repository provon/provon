/**
 * Neutral rule statement contract.
 *
 * A rule only says when it runs, what it matches, how it is evaluated, how a
 * verdict is adjudicated, and what generic actions it produces. It deliberately
 * carries no product-domain discriminator: which capability executes a rule is
 * resolved from its trigger and actions through a {@link RuleCapability}
 * registry owned by the composition layer.
 *
 * This module is side-effect free and depends on nothing. It is safe to import
 * from Node, Workers, the Workbench, and tests.
 */

// —— Trigger: the timing contract (synchronous on-path vs asynchronous) ——

export const TRIGGERS = [
  'tool_call_pre',
  'model_request_pre',
  'model_response_post',
  'conversation_settled',
  'backfill',
] as const;

export type Trigger = (typeof TRIGGERS)[number];

/**
 * A trigger value accepted from stored or imported data. Known triggers keep
 * autocomplete; unknown values stay representable so a newer writer can be
 * read by an older reader without the value being coerced away.
 */
export type AnyTrigger = Trigger | (string & {});

export function isKnownTrigger(value: string): value is Trigger {
  return (TRIGGERS as readonly string[]).includes(value);
}

// —— Match: domain-neutral selectors ——

export interface RuleMatch {
  /** Channels the rule applies to; absent means every channel. */
  channels?: readonly ('model' | 'tool' | 'conversation')[];
  /** Input/output direction of the observed exchange. */
  directions?: readonly ('input' | 'output')[];
  toolNames?: readonly string[];
  /** Multiple keywords combine with OR; matching is substring, case-insensitive. */
  keywords?: readonly string[];
  /** Harness/source identifiers, for example the transcript source name. */
  sources?: readonly string[];
  tags?: readonly string[];
  /**
   * Selectors this contract does not model (for example a domain-specific focus
   * area). They are preserved verbatim and interpreted only by the executor
   * that claims them.
   */
  extensions?: Readonly<Record<string, unknown>>;
}

// —— Evaluators: a rule may chain several ——

export type EvaluatorKind = 'deterministic' | 'decision_model' | 'llm';

export interface DeterministicEvaluator {
  kind: 'deterministic';
  /** Registered detector identifier understood by the executing capability. */
  detector: string;
  params?: Readonly<Record<string, unknown>>;
}

export interface DecisionModelEvaluator {
  kind: 'decision_model';
  /** Server-side model configuration reference; a calibrated decision model gates cheaply. */
  modelRef?: string;
  /** Calibrated admission probability threshold. */
  threshold?: number;
  params?: Readonly<Record<string, unknown>>;
}

export interface LlmEvaluator {
  kind: 'llm';
  modelRef?: string;
  /** review produces a bounded verdict; extract produces structured candidates. */
  task: 'review' | 'extract';
  /** Reference to a bounded output schema; extracted candidates must cite evidence. */
  outputSchemaRef?: string;
  params?: Readonly<Record<string, unknown>>;
}

export type Evaluator = DeterministicEvaluator | DecisionModelEvaluator | LlmEvaluator;

// —— Adjudication: configuration for reaching a verdict; the runtime result is a decision ——

export type FailurePolicy = 'closed' | 'open' | 'skip';
export type ReviewGate = 'none' | 'model' | 'human';

export interface Adjudication {
  /** Score threshold for publishing a result. */
  threshold?: number;
  /** Confidence threshold for publishing a result. */
  minConfidence?: number;
  /** What happens when an evaluator fails: deny, allow, or skip the rule. */
  failPolicy: FailurePolicy;
  /** Gate that must accept before a high-impact result is published. */
  review?: ReviewGate;
  budget?: {
    maxModelCalls?: number;
    timeoutMs?: number;
  };
}

// —— Actions: closed verbs, open targets resolved by registered sinks ——

export const ACTION_VERBS = ['enforce', 'record', 'emit', 'write'] as const;

export type ActionVerb = (typeof ACTION_VERBS)[number];

export function isActionVerb(value: string): value is ActionVerb {
  return (ACTION_VERBS as readonly string[]).includes(value);
}

export type EnforcementDecision = 'allow' | 'deny' | 'ask' | 'transform';

export interface EnforceAction {
  verb: 'enforce';
  decision: EnforcementDecision;
  /** Reference to a redaction/rewrite strategy when decision is transform. */
  transformRef?: string;
}

export interface RecordAction {
  verb: 'record';
  /** Neutral recording sink identifier, for example telemetry or check_record. */
  target: string;
}

export interface EmitAction {
  verb: 'emit';
  /** Open sink identifier owned by a registered capability. */
  target: string;
  options?: Readonly<Record<string, unknown>>;
}

export interface WriteAction {
  verb: 'write';
  /** Open storage sink identifier owned by a registered capability. */
  target: string;
  options?: Readonly<Record<string, unknown>>;
}

/**
 * An action this version does not recognize. The raw value is retained so a
 * newer writer's action survives read/write round trips instead of being dropped
 * or coerced into a known verb.
 */
export interface UnrecognizedAction {
  verb: string;
  raw: Readonly<Record<string, unknown>>;
}

export type PolicyAction =
  | EnforceAction
  | RecordAction
  | EmitAction
  | WriteAction
  | UnrecognizedAction;

// —— The rule statement ——

export interface Rule {
  /**
   * Stable identifier minted by the owning persistence domain. It is the row
   * primary key and stays unique within the project.
   */
  id: string;
  /**
   * Stable semantic key for a built-in rule — the detector/plugin/family token
   * the executing capability addresses (for example a catalog rule id). It is
   * distinct from the minted row {@link id}; absent for ad-hoc rules.
   */
  key?: string;
  enabled: boolean;
  trigger: AnyTrigger;
  match?: RuleMatch;
  evaluators: Evaluator[];
  adjudication: Adjudication;
  actions: PolicyAction[];
  /**
   * Opaque token selecting where a confirmed hit is retained. The allowed
   * vocabulary and the absent-value default are owned and interpreted by the
   * executing capability family; the contract only preserves the token
   * verbatim so a newer sink survives an older reader.
   */
  recordDestination?: string;
  /** Rule-level extension fields, preserved on export. */
  extensions?: Readonly<Record<string, unknown>>;
}

/**
 * Persistence/routing envelope. Ownership belongs to storage and assembly: it
 * selects the physical store, API resource, and executor binding. It is not part
 * of the neutral {@link Rule} semantics. The row primary key is
 * {@link Rule.id}; the stable natural key within a project and owner is
 * {@link Rule.key} (falling back to the id for ad-hoc rules).
 */
export interface StoredRule {
  /** Open ownership label assigned by the composition layer. */
  owner: string;
  bindingId: string;
  rule: Rule;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

// —— Family settings: per-owner configuration shared by a rule family ——

/**
 * Scheduling/backfill defaults for an asynchronous family. `enabled` is the
 * neutral switch; every remaining key is family-owned and preserved verbatim.
 */
export interface RuleFamilyScheduling {
  enabled?: boolean;
  [key: string]: unknown;
}

/**
 * Family-wide settings that apply to every rule carrying the same owner. The
 * neutral fields name recurring concerns (operating mode, failure token,
 * evidence capture, scheduling); their value shapes stay open because each
 * capability owns its vocabulary. Everything not modeled here is retained in
 * {@link RuleFamilySettings.extensions} so a projection never loses a field.
 */
export interface RuleFamilySettings {
  /** Family-wide mode token interpreted by the owning capability. */
  globalMode?: string;
  /** Default failure token; its allowed vocabulary is owned by the family. */
  failurePolicy?: string;
  /** Evidence capture policy; shape owned by the family. */
  evidenceCapture?: unknown;
  /** Scheduling and backfill defaults for asynchronous families. */
  scheduling?: RuleFamilyScheduling;
  /** Family-specific values not modeled by the neutral fields. */
  extensions?: Readonly<Record<string, unknown>>;
}

/**
 * The complete per-project rule document: every stored rule envelope plus the
 * family settings keyed by owner. Used by full reads, resets, and export.
 */
export interface RuleSetDocument {
  rules: StoredRule[];
  familySettings: Record<string, RuleFamilySettings>;
}

// —— Runtime guards for values crossing the persistence/API boundary ——

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Structural guard for a rule statement parsed from stored or wire JSON. */
export function isRule(value: unknown): value is Rule {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    typeof value.enabled === 'boolean' &&
    typeof value.trigger === 'string' &&
    Array.isArray(value.evaluators) &&
    isRecord(value.adjudication) &&
    typeof value.adjudication.failPolicy === 'string' &&
    Array.isArray(value.actions)
  );
}

/** Structural guard for a family-settings document parsed from JSON. */
export function isRuleFamilySettings(value: unknown): value is RuleFamilySettings {
  return isRecord(value);
}
