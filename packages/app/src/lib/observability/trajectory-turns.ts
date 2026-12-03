import type {
  ConversationTrajectoryStep,
  ConversationTrajectoryTurn,
} from '@provon/observability/conversation/trajectory-read-model';

export function sortTrajectoryTurns(
  turns: readonly ConversationTrajectoryTurn[],
): ConversationTrajectoryTurn[] {
  return [...turns]
    .map((turn) => ({ ...turn, steps: [...turn.steps].sort(compareTrajectorySteps) }))
    .sort((left, right) => {
      const leftFirst = left.steps[0];
      const rightFirst = right.steps[0];
      if (!leftFirst) return rightFirst ? 1 : 0;
      if (!rightFirst) return -1;
      return compareTrajectorySteps(leftFirst, rightFirst);
    });
}

export function flattenTrajectorySteps(
  turns: readonly ConversationTrajectoryTurn[],
): ConversationTrajectoryStep[] {
  return sortTrajectoryTurns(turns).flatMap((turn) => turn.steps);
}

export function findTrajectoryStepIndex(
  turns: readonly ConversationTrajectoryTurn[],
  traceId: string,
  spanId: string | null,
): number {
  const steps = flattenTrajectorySteps(turns);
  if (spanId) {
    const exact = steps.findIndex(
      (step) =>
        step.model_call.trace_id === traceId &&
        (step.model_call.span_id === spanId ||
          step.operations.some((operation) => operation.span_id === spanId)),
    );
    if (exact >= 0) return exact;
  }
  // Without an explicit spanId the anchor is the first (oldest) step of the
  // trace — opening a trace should start at its beginning, not jump to its
  // last step.
  return steps.findIndex((step) => step.model_call.trace_id === traceId);
}

export function findAnchorTrajectoryStep(
  turns: readonly ConversationTrajectoryTurn[],
  traceId: string,
  spanId: string | null,
): ConversationTrajectoryStep | null {
  const steps = flattenTrajectorySteps(turns);
  const index = findTrajectoryStepIndex(turns, traceId, spanId);
  return index >= 0 ? (steps[index] ?? null) : null;
}

function compareTrajectorySteps(
  left: ConversationTrajectoryStep,
  right: ConversationTrajectoryStep,
): number {
  return (
    left.model_call.started_at - right.model_call.started_at ||
    left.model_call.trace_id.localeCompare(right.model_call.trace_id) ||
    left.model_call.span_id.localeCompare(right.model_call.span_id)
  );
}
