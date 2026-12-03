import type { ConversationTrajectoryEvent } from '@provon/observability/conversation/trajectory';
import type { ConversationTrajectoryEvidence } from '@provon/observability/conversation/trajectory';
import {
  agentResponse,
  assistantMessage,
  invokeAgent,
  userMessage,
} from '../detectors/__fixtures__/delegation-input.js';
import { makeFixtureTrajectory } from '../detectors/__fixtures__/trajectory.js';
import {
  assistantMessage as misreadAssistantMessage,
  toolCall as misreadToolCall,
  toolResult as misreadToolResult,
} from '../detectors/__fixtures__/trajectory-events.js';
import { detectorEnvironmentFixture } from './detector-environment.js';
import type { DetectorEnvironment } from '../detectors/types.js';
import { diagnoseConversation } from '../diagnosis/index.js';
import { builtinDiagnosticCatalog } from '../detectors/catalog.js';
import type { DiagnosticCatalog } from '../detectors/catalog.js';
import type { DiagnosticTrajectory } from '../trajectory/projection.js';
import type { EvaluatedSignal } from '../signals/types.js';

/** A delegated invoke carrying an explicit instruction as its text content. */
export function delegatingInvoke(
  id: string,
  sequence: number,
  agentName: string,
  instruction: string,
): ConversationTrajectoryEvent {
  const base = invokeAgent(id, sequence, agentName);
  return {
    ...base,
    content: {
      role: null,
      text: instruction,
      blocks: [{ type: 'text', content: instruction }],
    },
  };
}

/**
 * A delegated retrieval whose subagent answered with background only and the
 * ledger marks the open fact unsatisfied. It deterministically produces a
 * `plan-step-omitted` candidate that requires semantic review, so it is
 * reviewed under rule_candidates and withheld under none.
 */
export function planStepTrajectory(): ConversationTrajectoryEvidence {
  return makeFixtureTrajectory({
    conversationId: 'conv-review-modes',
    events: [
      userMessage('u1', 0, 'Research the X100 model.'),
      delegatingInvoke(
        'ia1',
        1,
        'researcher',
        'find the current price and availability of the X100 model',
      ),
      {
        ...agentResponse(
          'r1',
          2,
          'researcher',
          'I reviewed the request and summarized the background.',
        ),
        source: {
          kind: 'message' as const,
          traceId: 'trace-1',
          spanId: 'span-r1',
          parentSpanId: 'span-ia1',
        },
      },
      {
        ...assistantMessage(
          'ctx1',
          4,
          'is_request_satisfied: { "answer": false, "reason": "not yet found price" }',
        ),
        kind: 'span' as const,
        source: {
          kind: 'span' as const,
          traceId: 'trace-1',
          spanId: 'span-ctx1',
          parentSpanId: null,
        },
      },
    ],
  });
}

/**
 * A trajectory that deterministically emits a `tool-result-misread` signal
 * whose policy allows exactly one reclassification target:
 * `invalid-tool-precondition`. Fixture for reclassification end-to-end.
 */
export function reclassifyTrajectory(): ConversationTrajectoryEvidence {
  return makeFixtureTrajectory({
    conversationId: 'conv-reclassify',
    events: [
      misreadToolCall(0, 'catalog', { collection: 'variants' }),
      misreadToolResult(1, 'catalog', {
        variants: {
          a: { id: 'a', available: true },
          b: { id: 'b', available: false },
          c: { id: 'c', available: true },
        },
      }),
      misreadAssistantMessage(2, 'There are 3 available variants.'),
    ],
  });
}

export interface BuiltReviewStage {
  trajectory: DiagnosticTrajectory;
  /** Every review-required signal reset to a `review` decision, ready for the stage. */
  candidates: EvaluatedSignal[];
  env: DetectorEnvironment;
}

/**
 * Run the deterministic (coverage none) diagnosis to build a real prepared
 * conversation, then reset every signal that coverage none withheld as
 * `model_review_unavailable` back to a `review` decision so it can be
 * fed directly to `executeReview`. This isolates the review execution without re-detecting.
 */
export async function buildReviewExecutionInput(opts: {
  trajectory: ConversationTrajectoryEvidence;
  catalog?: DiagnosticCatalog;
  env?: DetectorEnvironment;
  window?: { startMs: number; endMs: number };
}): Promise<BuiltReviewStage> {
  const catalog = opts.catalog ?? builtinDiagnosticCatalog;
  const env = opts.env ?? detectorEnvironmentFixture();
  const window = opts.window ?? { startMs: 0, endMs: 10_000 };
  const baseline = await diagnoseConversation(
    { trajectory: opts.trajectory, window, options: { env, profile: 'rule-signals' } },
    { catalog, env },
  );
  const candidates = baseline.signalAssessments.map((assessment) => {
    // Deterministic signals publish directly under none but enter the call as
    // review candidates under rule_candidates.
    if (
      assessment.decision.status === 'confirmed' &&
      assessment.decision.source === 'deterministic'
    ) {
      return {
        ...assessment,
        decision: { status: 'lead', reason: 'review_inconclusive' } as EvaluatedSignal['decision'],
        pendingReview: true,
      };
    }
    // Lexical seeds are withheld under the rule-signals baseline (either for
    // insufficient corroboration, or because review could not run) but enter the
    // call as review candidates under rule_candidates.
    if (
      assessment.decision.status === 'withheld' &&
      (assessment.decision.reason === 'model_review_unavailable' ||
        assessment.decision.reason === 'insufficient_corroboration')
    ) {
      return {
        ...assessment,
        decision: { status: 'lead', reason: 'review_inconclusive' } as EvaluatedSignal['decision'],
        pendingReview: true,
      };
    }
    // Corroborated lexical leads are leads under none but enter the call as
    // review candidates under rule_candidates.
    if (assessment.decision.status === 'lead') {
      return {
        ...assessment,
        decision: { status: 'lead', reason: 'review_inconclusive' } as EvaluatedSignal['decision'],
        pendingReview: true,
      };
    }
    // Mechanical withholds stay as-is.
    return assessment;
  });
  return { trajectory: baseline.trajectory, candidates, env };
}
