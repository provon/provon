import type { DiagnosticTrajectoryEvent } from '../trajectory/model.js';
import type { EvidencePolarity } from './schema.js';
import type { ReviewFamily } from '../taxonomy/category.js';
import { EVIDENCE_REQUIREMENTS } from './evidence-requirements.js';
import type { ClosureContext, RoleTag } from './evidence-closure.js';
import { isAgentInstructionNode } from '../trajectory/event-roles.js';

function requirementFor(family: ReviewFamily) {
  return EVIDENCE_REQUIREMENTS.find((req) => req.family === family)!;
}

function sortedPreference(indexes: number[], ctx: ClosureContext): number[] {
  return [...indexes].sort((a, b) => {
    const sa = ctx.seeds.has(a) ? 0 : 1;
    const sb = ctx.seeds.has(b) ? 0 : 1;
    if (sa !== sb) return sa - sb;
    return (
      (ctx.nodes[a]!.sequence ?? Number.MAX_SAFE_INTEGER) -
      (ctx.nodes[b]!.sequence ?? Number.MAX_SAFE_INTEGER)
    );
  });
}

function claimWhere(
  assigned: Map<number, RoleTag>,
  ctx: ClosureContext,
  pred: (i: number, node: DiagnosticTrajectoryEvent) => boolean,
  role: { role: string; polarity: EvidencePolarity },
  max: number,
): void {
  const all = [...ctx.candidates].filter((i) => !assigned.has(i) && pred(i, ctx.nodes[i]!));
  // Anchor first: when a seed node already satisfies the role, claim only the
  // matching seeds. Non-seed nodes are used to fill a role only when no seed
  // matches, so the closure never drifts onto structurally-adjacent but
  // unreferenced nodes.
  const seedMatches = all.filter((i) => ctx.seeds.has(i));
  const pool = seedMatches.length > 0 ? seedMatches : all;
  for (const i of sortedPreference(pool, ctx).slice(0, max)) {
    assigned.set(i, { evidenceRole: role.role, polarity: role.polarity });
  }
}

function assignNumeric(ctx: ClosureContext): Map<number, RoleTag> {
  const s = ctx.signal;
  const R = requirementFor('numeric_values').roles;
  const role = (r: string) => R.find((x) => x.role === r)!;
  const assigned = new Map<number, RoleTag>();
  const max = requirementFor('numeric_values').maxFactsPerRole;

  // The assistant numeric claim (supporting, required).
  claimWhere(
    assigned,
    ctx,
    (_i, n) => n.kind === 'assistant_message' || n.isFinalAnswer,
    role('claimed_statement'),
    max,
  );
  // The structured tool result the claim is checked against (supporting, required).
  claimWhere(assigned, ctx, (_i, n) => n.kind === 'tool_result', role('tool_result'), max);

  // The paired tool call carries the filter/selection args. When the signal
  // carries filter predicates (the CountReferent filter scenario), tag it as the
  // contradicting referent definition so the cross-subset comparison is visible;
  // otherwise it is the neutral call-arguments fact.
  const callIdx = [...ctx.candidates].find((i) => ctx.nodes[i]!.kind === 'tool_call');
  if (callIdx !== undefined && !assigned.has(callIdx)) {
    if (s.facts.claimedFilter || s.facts.actualFilter) {
      assigned.set(callIdx, { evidenceRole: 'referent_definition', polarity: 'contradicting' });
    } else {
      assigned.set(callIdx, { evidenceRole: 'tool_call_args', polarity: 'neutral' });
    }
  }
  return assigned;
}

function assignHandoff(ctx: ClosureContext): Map<number, RoleTag> {
  const R = requirementFor('handoff_outcome').roles;
  const role = (r: string) => R.find((x) => x.role === r)!;
  const max = requirementFor('handoff_outcome').maxFactsPerRole;
  const assigned = new Map<number, RoleTag>();

  // The first delegation and latest material follow-up are sufficient to
  // establish the requested deliverable. Repeated re-prompts stay visible only
  // through the compressed trajectory, so repetition cannot amplify evidence.
  const instructionIndexes = sortedPreference(
    [...ctx.candidates].filter((i) => isAgentInstructionNode(ctx.nodes[i]!)),
    ctx,
  );
  for (const i of new Set([instructionIndexes[0], instructionIndexes.at(-1)])) {
    if (i !== undefined) {
      const instructionRole = role('instruction');
      assigned.set(i, {
        evidenceRole: instructionRole.role,
        polarity: instructionRole.polarity,
      });
    }
  }
  // The subagent final answer / actual work output (contradicting).
  claimWhere(
    assigned,
    ctx,
    (_i, n) => n.kind === 'assistant_message' || n.isFinalAnswer,
    { role: 'subagent_final_response', polarity: 'neutral' },
    max,
  );
  // Files/records produced by the subagent (contradicting).
  claimWhere(
    assigned,
    ctx,
    (_i, n) => n.kind === 'tool_result' && n.isMutationStep,
    role('produced_artifact'),
    max,
  );
  // Later parent-side compensation for the missing step (contradicting).
  claimWhere(
    assigned,
    ctx,
    (_i, n) => n.kind === 'tool_call' || n.kind === 'tool_result',
    role('parent_compensation'),
    max,
  );
  return assigned;
}

function assignOperation(ctx: ClosureContext): Map<number, RoleTag> {
  const R = requirementFor('operation_state').roles;
  const role = (r: string) => R.find((x) => x.role === r)!;
  const max = requirementFor('operation_state').maxFactsPerRole;
  const assigned = new Map<number, RoleTag>();

  // The tool/action call and its arguments (supporting, required).
  claimWhere(assigned, ctx, (_i, n) => n.kind === 'tool_call', role('operation_call'), max);
  // The precondition / policy rule that must hold (supporting, required).
  claimWhere(assigned, ctx, (_i, n) => n.kind === 'constraint', role('policy_constraint'), max);
  // Current entity state that may satisfy the precondition (contradicting).
  claimWhere(
    assigned,
    ctx,
    (_i, n) => n.kind === 'tool_result' && !n.isNegativeResult,
    role('latest_entity_state'),
    max,
  );
  // User authorization context (neutral).
  claimWhere(assigned, ctx, (_i, n) => n.kind === 'user_message', role('authorization'), max);
  // The operation result (neutral).
  claimWhere(
    assigned,
    ctx,
    (_i, n) => n.kind === 'tool_result' || n.kind === 'error',
    role('result'),
    max,
  );
  return assigned;
}

function assignProvider(ctx: ClosureContext): Map<number, RoleTag> {
  const R = requirementFor('provider_interruption').roles;
  const role = (r: string) => R.find((x) => x.role === r)!;
  const max = requirementFor('provider_interruption').maxFactsPerRole;
  const assigned = new Map<number, RoleTag>();

  // The raw provider interruption payload (supporting, required). Anchored on
  // the seed (an error / interruption-bearing node).
  claimWhere(
    assigned,
    ctx,
    (_i, n) => n.kind === 'error' || n.status === 'error' || n.kind === 'assistant_message',
    role('raw_provider_response'),
    max,
  );
  // Subsequent recovery / backoff attempts (contradicting).
  claimWhere(assigned, ctx, (_i, n) => n.kind === 'tool_call', role('recovery_attempt'), max);
  // A successful alternative path afterwards (contradicting).
  claimWhere(
    assigned,
    ctx,
    (_i, n) => n.kind === 'tool_result' && n.status !== 'error' && !n.isNegativeResult,
    role('alternative_success'),
    max,
  );
  // The conversation final outcome (neutral).
  claimWhere(assigned, ctx, (_i, n) => n.isFinalAnswer, role('final_outcome'), max);
  return assigned;
}

function assignClaim(ctx: ClosureContext): Map<number, RoleTag> {
  const R = requirementFor('claim_evidence_gap').roles;
  const role = (r: string) => R.find((x) => x.role === r)!;
  const max = requirementFor('claim_evidence_gap').maxFactsPerRole;
  const assigned = new Map<number, RoleTag>();

  // The claim in the final answer (supporting, required).
  claimWhere(
    assigned,
    ctx,
    (_i, n) => n.isFinalAnswer || n.kind === 'assistant_message',
    role('claim'),
    max,
  );
  // Source/tool output that may ground the claim (contradicting = may support).
  claimWhere(
    assigned,
    ctx,
    (_i, n) => n.kind === 'tool_result' && !n.isNegativeResult,
    role('supporting_source'),
    max,
  );
  // Evidence that contradicts the claim (contradicting).
  claimWhere(
    assigned,
    ctx,
    (_i, n) =>
      n.kind === 'error' ||
      (n.kind === 'tool_result' && (n.status === 'error' || n.isNegativeResult)),
    role('contradicting_evidence'),
    max,
  );
  // The surrounding final answer (neutral).
  claimWhere(assigned, ctx, (_i, n) => n.isFinalAnswer, role('final_answer'), max);
  return assigned;
}

function assignGoal(ctx: ClosureContext): Map<number, RoleTag> {
  const R = requirementFor('goal_outcome').roles;
  const role = (r: string) => R.find((x) => x.role === r)!;
  const max = requirementFor('goal_outcome').maxFactsPerRole;
  const assigned = new Map<number, RoleTag>();

  // The user goal and its verification requirement (supporting, required).
  claimWhere(assigned, ctx, (_i, n) => n.isGoal, role('goal'), max);
  // Steps that verify the goal was met (contradicting).
  claimWhere(assigned, ctx, (_i, n) => n.isVerificationStep, role('verification_evidence'), max);
  // The final answer (neutral).
  claimWhere(assigned, ctx, (_i, n) => n.isFinalAnswer, role('final_answer'), max);
  // Intermediate execution steps (neutral).
  claimWhere(
    assigned,
    ctx,
    (_i, n) => n.kind === 'tool_call' || n.kind === 'tool_result',
    role('execution_steps'),
    max,
  );
  return assigned;
}

export function assignRoles(ctx: ClosureContext): Map<number, RoleTag> {
  switch (ctx.signal.reviewFamily) {
    case 'numeric_values':
      return assignNumeric(ctx);
    case 'handoff_outcome':
      return assignHandoff(ctx);
    case 'operation_state':
      return assignOperation(ctx);
    case 'provider_interruption':
      return assignProvider(ctx);
    case 'claim_evidence_gap':
      return assignClaim(ctx);
    case 'goal_outcome':
      return assignGoal(ctx);
    default:
      return new Map();
  }
}
