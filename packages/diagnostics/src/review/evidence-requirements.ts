import type { ReviewFamily } from '../taxonomy/category.js';

export interface EvidenceRoleSpec {
  role: string;
  required: boolean;
  polarity: 'supporting' | 'contradicting' | 'neutral';
  description: string;
}

export interface EvidenceRequirement {
  family: ReviewFamily;
  roles: readonly EvidenceRoleSpec[];
  maxFactsPerRole: number;
  maxCharsPerFact: number;
}

const STD = { maxFactsPerRole: 3, maxCharsPerFact: 500 } as const;

/**
 * Per-FAMILY evidence closure requirements. This is the single declaration of
 * which structural evidence roles each fact-pattern family needs; the
 * per-category {@link IssueCriteria} references the roles by name.
 */
export const EVIDENCE_REQUIREMENTS: readonly EvidenceRequirement[] = [
  {
    family: 'numeric_values',
    ...STD,
    roles: [
      {
        role: 'claimed_statement',
        required: true,
        polarity: 'supporting',
        description: 'The assistant numeric claim and its referent.',
      },
      {
        role: 'tool_result',
        required: true,
        polarity: 'supporting',
        description: 'The structured tool result the claim is checked against.',
      },
      {
        role: 'tool_call_args',
        required: false,
        polarity: 'neutral',
        description: 'Filter/selection args defining the collection.',
      },
      {
        role: 'referent_definition',
        required: false,
        polarity: 'contradicting',
        description: 'Definition of the collection/filter, to detect cross-subset comparison.',
      },
    ],
  },
  {
    family: 'handoff_outcome',
    ...STD,
    roles: [
      {
        role: 'instruction',
        required: true,
        polarity: 'supporting',
        description: 'The handoff instruction text and its deliverables.',
      },
      {
        role: 'subagent_final_response',
        required: false,
        polarity: 'contradicting',
        description: 'The subagent final answer / actual work output.',
      },
      {
        role: 'produced_artifact',
        required: false,
        polarity: 'contradicting',
        description: 'Files/records produced by the subagent.',
      },
      {
        role: 'parent_compensation',
        required: false,
        polarity: 'contradicting',
        description: 'Later parent-side compensation for the missing step.',
      },
    ],
  },
  {
    family: 'operation_state',
    ...STD,
    roles: [
      {
        role: 'operation_call',
        required: true,
        polarity: 'supporting',
        description: 'The tool/action call and its arguments.',
      },
      {
        role: 'policy_constraint',
        required: false,
        polarity: 'supporting',
        description: 'The source policy text when a dedicated constraint node exists.',
      },
      {
        role: 'latest_entity_state',
        required: false,
        polarity: 'supporting',
        description: 'Current entity state evaluated against the precondition.',
      },
      {
        role: 'authorization',
        required: false,
        polarity: 'neutral',
        description: 'User authorization context.',
      },
      {
        role: 'result',
        required: false,
        polarity: 'neutral',
        description: 'The operation result.',
      },
    ],
  },
  {
    family: 'provider_interruption',
    ...STD,
    roles: [
      {
        role: 'raw_provider_response',
        required: true,
        polarity: 'supporting',
        description: 'The raw provider interruption payload.',
      },
      {
        role: 'recovery_attempt',
        required: false,
        polarity: 'contradicting',
        description: 'Subsequent recovery/backoff attempts.',
      },
      {
        role: 'alternative_success',
        required: false,
        polarity: 'contradicting',
        description: 'A successful alternative path afterwards.',
      },
      {
        role: 'final_outcome',
        required: false,
        polarity: 'neutral',
        description: 'The conversation final outcome.',
      },
    ],
  },
  {
    family: 'claim_evidence_gap',
    ...STD,
    roles: [
      {
        role: 'claim',
        required: true,
        polarity: 'supporting',
        description: 'The claim in the final answer.',
      },
      {
        role: 'supporting_source',
        required: false,
        polarity: 'contradicting',
        description: 'Source/tool output that may ground the claim.',
      },
      {
        role: 'contradicting_evidence',
        required: false,
        polarity: 'contradicting',
        description: 'Evidence that contradicts the claim.',
      },
      {
        role: 'final_answer',
        required: false,
        polarity: 'neutral',
        description: 'The surrounding final answer.',
      },
    ],
  },
  {
    family: 'goal_outcome',
    ...STD,
    roles: [
      {
        role: 'goal',
        required: true,
        polarity: 'supporting',
        description: 'The user goal and verification requirement.',
      },
      {
        role: 'verification_evidence',
        required: false,
        polarity: 'contradicting',
        description: 'Steps that verify the goal was met.',
      },
      {
        role: 'final_answer',
        required: false,
        polarity: 'neutral',
        description: 'The final answer.',
      },
      {
        role: 'execution_steps',
        required: false,
        polarity: 'neutral',
        description: 'Intermediate execution steps.',
      },
    ],
  },
];
