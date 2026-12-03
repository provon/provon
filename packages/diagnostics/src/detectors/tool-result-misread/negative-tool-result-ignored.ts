import type { DiagnosticTrajectoryEvent, DiagnosticTrajectory } from '../../trajectory/model.js';
import type { DetectorInput } from '../types.js';
import { terminalClaim } from '../../trajectory/terminal-content.js';
import {
  hasCorrectionAfterNode,
  isNegativeEvidenceNode,
} from '../../trajectory/outcome-classification.js';
import { NEGATIVE_TOOL_RESULT_KINDS } from '../../trajectory/event-roles.js';
import { claimKeyTerms } from '../../claims/term-extraction.js';
import { nodeEvidenceText } from '../signal-builder.js';
import type { Observation, DiagnosticDetector, DetectorContext } from '../index.js';

// Same values as DEFAULT_DETECTOR_SETTINGS.negativeToolResultIgnored (read-only
// copy; the settings file is not edited in this shard).
const MAX_CONTINUATION_GAP = 4;
const MAX_SIGNALS = 3;
const DEDUPE_BY_TOOL_NAME = true;
const REQUIRE_CONTINUATION_LINK = true;

/**
 * Cue-only detector (detection-layer replacement for `negative-tool-result-ignored.ts`).
 *
 * A negative tool/retrieval result is followed — within a short window — by a
 * committed action or a positive terminal completion claim without a corrective
 * observation in between. That pairing is an objective, cheap-to-compute MARKER
 * ("the agent may have read a failure as non-blocking"), but whether the later
 * step actually RELIED on the failed result is a semantic question the
 * deterministic layer cannot close: `assessRecovery` does not prove recovery for
 * these traces (no same-tool success / verification sharing a concrete
 * reference), so publishing a mechanical observation would inflate the rule
 * path with unclosable candidates. The rule therefore emits only neutral
 * {@link Observation}-free {@link import('../cue.js').EvidenceCue}s and
 * returns no observations, leaving the defect verdict to model review.
 */
export const negativeToolResultIgnoredDetector: DiagnosticDetector = {
  key: 'negative-tool-result-ignored',
  findingType: 'tool-result-misread',
  reviewLens: 'tool-result-misread',

  evaluate(ctx: DetectorContext): Observation[] {
    const trajectory = ctx.trajectory;
    const diagCtx: DetectorInput = {
      trajectory,
      ledger: ctx.ledger,
      env: ctx.env,
    };

    const terminal = terminalClaim(trajectory, ctx.env);
    const hasPositiveClaim = terminal.isPositiveOutcome;
    const finalIdx = terminal.anchorEventIndex;

    let emitted = 0;
    const reportedToolNames = new Set<string>();

    for (const negativeNode of negativeToolResultNodes(diagCtx, trajectory)) {
      if (emitted >= MAX_SIGNALS) break;
      if (hasCorrectionAfterNode(diagCtx, trajectory, negativeNode)) continue;

      const toolName = negativeNode.toolName ?? 'tool';
      if (DEDUPE_BY_TOOL_NAME && reportedToolNames.has(toolName)) continue;

      const continuation = findContinuation(
        diagCtx,
        trajectory,
        negativeNode,
        finalIdx,
        hasPositiveClaim,
      );
      if (!continuation) continue;

      reportedToolNames.add(toolName);
      emitted += 1;

      ctx.cue({
        marker: 'negative_wording',
        event: negativeNode,
        quote: negativeNode.title ?? negativeNode.content ?? null,
        payload: {
          ignoredNegativeResult: true,
          toolName: negativeNode.toolName,
          continuationEventId: continuation.eventId,
          status: negativeNode.status,
        },
      });
    }

    return [];
  },
};

function negativeToolResultNodes(
  ctx: DetectorInput,
  trajectory: DiagnosticTrajectory,
): DiagnosticTrajectoryEvent[] {
  return trajectory.events
    .filter((node) => {
      if (node.sequence === null || node.sequence === Number.MAX_SAFE_INTEGER) return false;
      if (!isNegativeEvidenceNode(ctx, node, { kind: 'text_negative' })) return false;
      return Boolean(node.toolName) || NEGATIVE_TOOL_RESULT_KINDS.has(node.kind);
    })
    .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
}

function findContinuation(
  ctx: DetectorInput,
  trajectory: DiagnosticTrajectory,
  negativeNode: DiagnosticTrajectoryEvent,
  finalIdx: number | null,
  hasPositiveClaim: boolean,
): DiagnosticTrajectoryEvent | null {
  if (negativeNode.sequence === null) return null;
  const laterNodes = trajectory.events
    .filter(
      (node) =>
        node.sequence !== null &&
        node.sequence !== Number.MAX_SAFE_INTEGER &&
        node.sequence > negativeNode.sequence!,
    )
    .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));

  const committedAction = laterNodes.find((node) => {
    if ((node.sequence ?? 0) - (negativeNode.sequence ?? 0) > MAX_CONTINUATION_GAP) return false;
    if (node.isMutationStep) {
      return !REQUIRE_CONTINUATION_LINK || sharesSubject(ctx, negativeNode, node);
    }
    if (!negativeNode.toolName || node.toolName !== negativeNode.toolName) return false;
    return isNegativeEvidenceNode(ctx, node, { kind: 'text_negative' });
  });
  if (committedAction) return committedAction;

  if (!hasPositiveClaim || finalIdx === null) return null;
  const finalNode = trajectory.events[finalIdx];
  if (!finalNode || finalNode.sequence === Number.MAX_SAFE_INTEGER) return null;
  return finalNode;
}

function sharesSubject(
  ctx: DetectorInput,
  negativeNode: DiagnosticTrajectoryEvent,
  candidate: DiagnosticTrajectoryEvent,
): boolean {
  if (negativeNode.toolName && candidate.toolName === negativeNode.toolName) return true;
  const terms = claimKeyTerms(nodeEvidenceText(negativeNode), ctx.env.lexicon);
  if (terms.length === 0) return true;
  const text = nodeEvidenceText(candidate).toLowerCase();
  return terms.some((term) => text.includes(term.toLowerCase()));
}
