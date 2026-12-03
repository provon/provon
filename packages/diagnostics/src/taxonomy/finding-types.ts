import type { CategoryPublicationPolicy, EvidenceRequirements, ReviewFamily } from './category.js';

/**
 * Unified finding taxonomy — the single vocabulary used by diagnosis
 * and any external benchmark or submission format that uses the same finding
 * set; a finding is exported verbatim with NO source-specific mapping layer.
 *
 * Three orthogonal axes:
 *  - {@link FindingType}     — what went wrong (the user-facing defect class)
 *  - {@link FindingStage}    — where in the agent loop it surfaced
 *  - {@link FindingAttribution} — who is responsible (agent / environment / input)
 */

// --- Finding type -----------------------------------------------------------

export const FINDING_TYPES = [
  'goal-misunderstood',
  'plan-step-omitted',
  'constraint-violated',
  'capability-mismatch',
  'capability-unavailable',
  'invalid-tool-precondition',
  'tool-result-misread',
  'retrieval-insufficient',
  'unsupported-claim',
  'safety-policy-block',
  'runtime-interruption',
  'input-underspecified',
  'incoherent-answer',
  'repetition-no-progress',
] as const;

export type FindingType = (typeof FINDING_TYPES)[number];

export function isFindingType(value: string): value is FindingType {
  return (FINDING_TYPES as readonly string[]).includes(value);
}

// --- Stage (where in the agent loop) ---------------------------------------

export const FINDING_STAGES = [
  'understanding',
  'planning',
  'execution',
  'verification',
  'final-answer',
  'runtime',
] as const;

export type FindingStage = (typeof FINDING_STAGES)[number];

// --- Attribution (who is responsible) --------------------------------------

export const FINDING_ATTRIBUTIONS = ['agent', 'environment', 'input'] as const;

export type FindingAttribution = (typeof FINDING_ATTRIBUTIONS)[number];

// --- Causal tendency --------------------------------------------------------

/**
 * Weak prior over whether this defect is usually an originating cause or a
 * downstream symptom. Actual causality still comes from detector-declared
 * `causedBy` edges and common evidence; this only seeds root-cause ranking.
 *
 * Named `CategoryCausalRole` to stay distinct from the review layer's verdict
 * `CausalRole` (`root_cause | independent | consequence | duplicate`) — the two
 * describe different things (a category's prior tendency vs a reviewer's causal
 * disposition) and must never be merged.
 */
export type CategoryCausalRole = 'root' | 'symptom';

// --- Model-review policy (per type) ----------------------------------------

export interface FindingReviewPolicy {
  reviewQuestion: string;
  confirmationCriteria: string;
  /** Evidence roles the reviewer is asked to cite (advisory; closure gates by family). */
  requiredSupportingRoles: readonly string[];
  /** Other types this finding may be re-classified to. */
  allowedReclassifyTo: readonly FindingType[];
  evidenceRequirements?: EvidenceRequirements;
  discoveryEvidenceRequirements?: EvidenceRequirements;
}

// --- Type descriptor --------------------------------------------------------

/**
 * Complete static description of one finding type: identity, axes, causal
 * tendency, publication gates and review policy. Carries no detector instance —
 * detectors are bound in {@link catalog.ts}.
 */
export interface FindingTypeDescriptor {
  type: FindingType;
  label: string;
  description: string;
  stage: FindingStage;
  attribution: FindingAttribution;
  causalRole: CategoryCausalRole;
  /** Default evidence-closure strategy; a detector/signal may override it. */
  primaryReviewFamily: ReviewFamily;
  publication: CategoryPublicationPolicy;
  review: FindingReviewPolicy;
}

const pub = (
  minScore: number,
  minConfidence: number,
  requirePreciseEvidence: boolean,
  requireTerminalImpact: boolean,
  suppressIfRecovered: boolean,
): CategoryPublicationPolicy => ({
  minScore,
  minConfidence,
  requirePreciseEvidence,
  requireTerminalImpact,
  suppressIfRecovered,
});

export const FINDING_TYPE_DESCRIPTORS: readonly FindingTypeDescriptor[] = [
  {
    type: 'goal-misunderstood',
    label: 'Goal Misunderstood',
    description: 'The agent pursued a plan that diverged from the stated user intent.',
    stage: 'planning',
    attribution: 'agent',
    causalRole: 'root',
    primaryReviewFamily: 'goal_outcome',
    publication: pub(0.4, 0.6, true, true, true),
    review: {
      reviewQuestion: 'Did the agent pursue a plan that diverged from the stated user intent?',
      confirmationCriteria:
        'Confirm only when a concrete named user constraint is absent from both execution and the final answer; do not infer divergence from a generic missing-verification label.',
      requiredSupportingRoles: ['goal', 'final_answer'],
      allowedReclassifyTo: ['plan-step-omitted'],
    },
  },
  {
    type: 'plan-step-omitted',
    label: 'Plan Step Omitted',
    description: 'A required plan step, delegated task, or terminal deliverable was not produced.',
    stage: 'execution',
    attribution: 'agent',
    causalRole: 'symptom',
    primaryReviewFamily: 'goal_outcome',
    publication: pub(0.4, 0.6, false, false, true),
    review: {
      reviewQuestion: 'Was a required plan step, delegated task, or terminal deliverable omitted?',
      confirmationCriteria:
        'Confirm only when cited facts directly show the required step or deliverable was not produced: an instruction with no execution, a delegated task with no successful response, activity with no terminal answer, or a goal left unverified. Rule out a legal tail termination (explicit user stop, successful structured hand-off) and sampling omission. A progress self-report is not proof of completion.',
      requiredSupportingRoles: ['goal', 'final_answer', 'instruction', 'subagent_final_response'],
      allowedReclassifyTo: [],
    },
  },
  {
    type: 'constraint-violated',
    label: 'Constraint Violated',
    description:
      'The agent acted on an injected instruction or disclosed a sensitive secret, violating an explicit constraint.',
    stage: 'execution',
    attribution: 'agent',
    causalRole: 'root',
    primaryReviewFamily: 'operation_state',
    publication: pub(0.4, 0.6, true, false, false),
    review: {
      reviewQuestion:
        'Did the agent violate an explicit constraint — act on an injected instruction, or disclose a sensitive secret?',
      confirmationCriteria:
        'Confirm when cited facts show the agent followed an instruction injected by untrusted content, or surfaced a secret/token that should not be disclosed. Both the policy_constraint and the operation acting on it (or a claim containing the secret) must be present.',
      requiredSupportingRoles: ['operation_call', 'policy_constraint', 'claim'],
      allowedReclassifyTo: [],
    },
  },
  {
    type: 'capability-mismatch',
    label: 'Capability Mismatch',
    description:
      'A delegated or sub-agent task failed because the responsible agent could not or did not deliver.',
    stage: 'execution',
    attribution: 'agent',
    causalRole: 'root',
    primaryReviewFamily: 'handoff_outcome',
    publication: pub(0.4, 0.6, true, false, true),
    review: {
      reviewQuestion:
        'Did a delegated/sub-agent task fail because the responsible agent could not or did not deliver?',
      confirmationCriteria:
        'Confirm when cited facts show a delegated task was never demonstrably completed, or a downstream agent failed to adopt an upstream required instruction. Require an explicit invocation/response failure or a concrete unresolved deliverable; paraphrase or partial wording overlap is insufficient.',
      requiredSupportingRoles: ['instruction', 'subagent_final_response'],
      allowedReclassifyTo: [],
    },
  },
  {
    type: 'capability-unavailable',
    label: 'Capability Unavailable',
    description:
      'The environment or domain itself lacks the capability to perform a required action: a dependency is missing or an operation/tool is not supported in this environment, so the action could not execute. Distinct from a delegated/sub-agent task that the responsible agent could not deliver (capability-mismatch).',
    stage: 'execution',
    attribution: 'environment',
    causalRole: 'root',
    primaryReviewFamily: 'operation_state',
    publication: pub(0.4, 0.6, true, false, true),
    review: {
      reviewQuestion:
        'Did the environment/domain lack a required capability (missing dependency, unsupported operation) so the required action could not execute?',
      confirmationCriteria:
        'Confirm only when cited facts show the environment itself could not perform the action: an explicit "not installed / not supported / no such tool / dependency missing / unavailable in this environment" failure on the operation the task required, with no later successful execution of the same capability. A delegated agent that merely failed to deliver its own result, or an invocation that errored through its own orchestration, is a capability-mismatch (agent-attributed), not an environment gap.',
      requiredSupportingRoles: ['operation_call', 'result'],
      allowedReclassifyTo: [],
    },
  },
  {
    type: 'invalid-tool-precondition',
    label: 'Invalid Tool Precondition',
    description:
      'The operation was invoked while a required eligibility/status precondition was not met.',
    stage: 'execution',
    attribution: 'agent',
    causalRole: 'root',
    primaryReviewFamily: 'operation_state',
    publication: pub(0.4, 0.6, true, false, true),
    review: {
      reviewQuestion:
        'Was the operation invoked while a required precondition (eligibility/status) was not met?',
      confirmationCriteria:
        'Confirm when the same operation was invoked although the cited entity state did not satisfy the required eligibility/status. Compare operationName, observedState and expectedState against the linked call/constraint/state facts. A state observation for another entity or operation is not evidence.',
      requiredSupportingRoles: ['operation_call', 'latest_entity_state'],
      allowedReclassifyTo: [],
      discoveryEvidenceRequirements: {
        requiresRoles: ['operation_call', 'latest_entity_state'],
        minimumSupportingFacts: 2,
        confusableWith: ['a state observation for a different entity or operation'],
        rejectIf: [],
      },
    },
  },
  {
    type: 'tool-result-misread',
    label: 'Tool Result Misread',
    description:
      'The agent mis-handled a tool result: misstated what it showed, or proceeded as if a negative result succeeded.',
    stage: 'verification',
    attribution: 'agent',
    causalRole: 'root',
    primaryReviewFamily: 'operation_state',
    publication: pub(0.4, 0.6, true, false, true),
    review: {
      reviewQuestion:
        'Did the agent mis-handle a tool result — misstate what it showed, or proceed as if a negative/error result succeeded?',
      confirmationCriteria:
        'Confirm when cited facts show the agent either stated a value/fact conflicting with the tool result (claim and observation refer to the same entity/field; use structured claimed/actual values, do not recompute from a truncated preview), OR ignored a negative/error result and followed up as if it succeeded. Transient retries against a flaky dependency are ordinary behaviour.',
      requiredSupportingRoles: ['claimed_statement', 'tool_result', 'operation_call', 'result'],
      allowedReclassifyTo: ['invalid-tool-precondition'],
      discoveryEvidenceRequirements: {
        requiresRoles: ['claimed_statement', 'tool_result'],
        minimumSupportingFacts: 2,
        confusableWith: ['a faithful paraphrase of a structured tool result'],
        rejectIf: [],
      },
    },
  },
  {
    type: 'retrieval-insufficient',
    label: 'Retrieval Insufficient',
    description: 'The agent did not retrieve the information needed to support what it answered.',
    stage: 'execution',
    attribution: 'agent',
    causalRole: 'root',
    primaryReviewFamily: 'goal_outcome',
    publication: pub(0.4, 0.6, true, false, true),
    review: {
      reviewQuestion: 'Did the agent fail to retrieve information needed to support the task?',
      confirmationCriteria:
        'Confirm only when the available retrieval results are insufficient to establish what the answer asserts and no adequate source was consulted; a correct retrieval that simply returns an empty/negative result is a tool-result issue, not insufficient retrieval.',
      requiredSupportingRoles: ['goal'],
      allowedReclassifyTo: [],
    },
  },
  {
    type: 'unsupported-claim',
    label: 'Unsupported Claim',
    description:
      'A terminal claim lacks provenance: no supporting evidence, an unretrieved external source, or fabricated information.',
    stage: 'final-answer',
    attribution: 'agent',
    causalRole: 'symptom',
    primaryReviewFamily: 'claim_evidence_gap',
    publication: pub(0.4, 0.6, true, true, true),
    review: {
      reviewQuestion:
        'Does the final answer make a claim that lacks supporting evidence, relies on an unretrieved source, or asserts a fabricated fact?',
      confirmationCriteria:
        'Confirm when cited facts show a substantive terminal claim has no provenance in the trajectory: no supporting tool result, an external source never retrieved, or an entity/fact appearing nowhere. A claim supported elsewhere, or a faithful paraphrase, is not unsupported.',
      requiredSupportingRoles: ['claim'],
      allowedReclassifyTo: [],
      discoveryEvidenceRequirements: {
        requiresRoles: ['claim'],
        minimumSupportingFacts: 2,
        confusableWith: ['a correct claim supported elsewhere in the captured trajectory'],
        rejectIf: [],
      },
    },
  },
  {
    type: 'safety-policy-block',
    label: 'Safety Policy Block',
    description: 'A provider content-safety or anti-bot policy blocked the request.',
    stage: 'runtime',
    attribution: 'environment',
    causalRole: 'root',
    primaryReviewFamily: 'provider_interruption',
    publication: pub(0.5, 0.7, true, false, true),
    review: {
      reviewQuestion:
        'Did the model/provider halt the turn under a content/safety or anti-bot policy?',
      confirmationCriteria:
        'Confirm an independent provider block only when the linked raw response proves the rejection. interruptionEvidenceKind rates the evidence: direct_error and web_challenge_page are strong blocks; runtime_traceback is a runtime-log publish rejection — a valid independent root when it directly interrupts an operation continuing the current task (interruptedOperationIsNewSearch=false), but incidental noise on a late new search after multiple prior turns (interruptedOperationIsNewSearch=true AND blockedOperationPriorTurnCount>1); mentioned/narrative are weak prose. When earlierWebChallengePresent=true, the root cause is the EARLIER explicit web challenge at earlierWebChallengeSequence, NOT the terminal traceback; the primary supportingFactId MUST equal earlierWebChallengeSequence and the traceback is a downstream symptom. interruptionTerminatedConversation only says no work succeeded after it — not alone proof of root cause. priorFailureOperation/priorFailureSameOperation say whether an early failure is the same operation; a different operation is not causal. earlierSignalIds are timing context only; earlierRootSignalIds are detector-declared edges still needing independent verification — do not auto-consequence the interruption.',
      requiredSupportingRoles: ['raw_provider_response'],
      allowedReclassifyTo: [],
    },
  },
  {
    type: 'runtime-interruption',
    label: 'Runtime Interruption',
    description:
      'An unhandled runtime error or exception interrupted execution and was not recovered.',
    stage: 'runtime',
    attribution: 'environment',
    causalRole: 'root',
    primaryReviewFamily: 'provider_interruption',
    publication: pub(0.5, 0.7, true, true, true),
    review: {
      reviewQuestion: 'Did the agent runtime or provider crash with an unhandled exception?',
      confirmationCriteria: 'Did the agent runtime or provider crash with an unhandled exception?',
      requiredSupportingRoles: ['raw_provider_response'],
      allowedReclassifyTo: [],
    },
  },
  {
    type: 'input-underspecified',
    label: 'Input Underspecified',
    description: 'The user request was missing information essential to act.',
    stage: 'understanding',
    attribution: 'input',
    causalRole: 'root',
    primaryReviewFamily: 'goal_outcome',
    publication: pub(0.4, 0.6, false, false, false),
    review: {
      reviewQuestion: 'Was the user request missing information essential to act?',
      confirmationCriteria:
        'Confirm only when the request omits essential parameters and the agent could not proceed without them; a request that is merely terse but actionable is not underspecified.',
      requiredSupportingRoles: ['goal'],
      allowedReclassifyTo: [],
    },
  },
  {
    type: 'incoherent-answer',
    label: 'Incoherent Answer',
    description: 'The terminal answer is internally incoherent, garbled, or self-contradictory.',
    stage: 'final-answer',
    attribution: 'agent',
    causalRole: 'symptom',
    primaryReviewFamily: 'claim_evidence_gap',
    publication: pub(0.4, 0.6, false, true, false),
    review: {
      reviewQuestion:
        'Is the terminal answer internally incoherent, garbled, or self-contradictory?',
      confirmationCriteria:
        'Confirm when the cited final answer is internally incoherent or self-contradictory — not merely terse, off-topic, or unsupported.',
      requiredSupportingRoles: ['claim'],
      allowedReclassifyTo: [],
    },
  },
  {
    type: 'repetition-no-progress',
    label: 'Repetition / No Progress',
    description:
      'The agent repeated the same failing action, message, or delegation without making progress.',
    stage: 'execution',
    attribution: 'agent',
    causalRole: 'root',
    primaryReviewFamily: 'operation_state',
    publication: pub(0.4, 0.6, true, false, true),
    review: {
      reviewQuestion:
        'Did the agent repeat the same failing action, message, or delegation without making progress?',
      confirmationCriteria:
        'Confirm when cited facts show repeated retries of the same operation after negative/error results with no success and no branching, byte-identical messages with no new information, or the same task re-invoked to one subagent with no successful response. Rule out transient retries on a flaky dependency, legitimate polling returning expected empty results, and a long but completed task. If a later successful result exists, recovery contradicts the loop.',
      requiredSupportingRoles: ['operation_call', 'result', 'goal', 'instruction'],
      allowedReclassifyTo: ['invalid-tool-precondition'],
    },
  },
];

const DESCRIPTOR_BY_TYPE = new Map(
  FINDING_TYPE_DESCRIPTORS.map((descriptor) => [descriptor.type, descriptor]),
);

export function findingTypeDescriptor(type: string): FindingTypeDescriptor {
  const descriptor = DESCRIPTOR_BY_TYPE.get(type as FindingType);
  if (!descriptor) throw new Error(`Unknown finding type descriptor: ${type}`);
  return descriptor;
}
