/**
 * Build the thin fact ledger for one conversation. Pure and deterministic.
 *
 * The ledger is now a small bundle of facts read by every detector: the
 * deterministic conversation facts (paired operations, claims, preconditions)
 * plus the proven outcome-status claim-vs-read contradictions. It no longer
 * materializes goal/plan/action/result/claim/verification rows or effects —
 * detectors that need delegated-plan groups call the `buildPlanLifecycles`
 * reconstruction directly, and the count/precondition/ proof consumers read
 * `facts.operations`.
 */
import type { DiagnosticTrajectory, DiagnosticTrajectoryEvent } from '../trajectory/model.js';
import { extractConversationFacts } from './extract.js';
import { findOutcomeStatusContradictions } from './outcome-status.js';
import type { AssistantClaimFact } from './types.js';
import type { Ledger } from './ledger-model.js';
import type { DetectorEnvironment } from '../detectors/types.js';

/**
 * Assistant prose embedded in tool-calling turns (tool_call events). The
 * projection deliberately excludes this from answer-grounding claims, but a
 * structured read can contradict a status assertion embedded in it;
 * outcome-status scans it only for mechanical contradictions, never promoting
 * it to a completion claim. Tool-call events carry the assistant's prose in
 * `content` alongside the call arguments.
 */
function spanProseObservations(trajectory: DiagnosticTrajectory): AssistantClaimFact[] {
  const out: AssistantClaimFact[] = [];
  for (const event of trajectory.events) {
    if (event.kind !== 'tool_call') continue;
    const text = (event as DiagnosticTrajectoryEvent).content?.trim() ?? '';
    if (!text) continue;
    out.push({ event, text });
  }
  return out;
}

/**
 * Build the thin ledger for one conversation. Pure and deterministic.
 */
export function buildLedger(trajectory: DiagnosticTrajectory, env: DetectorEnvironment): Ledger {
  const facts = extractConversationFacts(trajectory, env.lexicon);
  return {
    conversationId: trajectory.conversationId,
    facts,
    outcomeStatusContradictions: findOutcomeStatusContradictions(
      facts,
      env.toolBehavior?.outcomeStatusMappings ?? [],
      spanProseObservations(trajectory),
    ),
  };
}
