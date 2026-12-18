import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import { EXECUTION_NODE_KINDS } from '../../trajectory/event-roles.js';
import { representativeEvent } from '../../trajectory/evidence-references.js';
import { assessRecovery } from '../../trajectory/recovery.js';
import { signatureToken } from '../../trajectory/projection.js';
import { buildObservation } from '../index.js';
import type { Observation, DiagnosticDetector, DetectorContext } from '../index.js';
import { eventRef } from '../signal-builder.js';

/**
 * Mechanical sequence detector (detection-layer replacement for `repeated-failed-tool-use.ts`).
 *
 * The same tool producing a tight burst of STRUCTURALLY failed results is a
 * closed sequence fact: repeated `error`-status/`error`-kind outcomes for one
 * tool within a small step gap means the agent kept retrying a call that could
 * not work rather than branching. Only structured failure fields count (no prose
 * success/failure regex); empty/placeholder results are not failures here.
 *
 * A burst the agent later escaped (an explicit `ok`-status same-tool success, a
 * verification step, or an alternative path sharing a concrete reference) is
 * flagged `recovered` and withheld by the objective gate.
 */

// Minimum structurally failed attempts that establish a repeated-failure run.
const MIN_FAILURES = 2;

interface FailureRun {
  toolName: string;
  nodes: DiagnosticTrajectoryEvent[];
}

export const repeatedFailedToolUseDetector: DiagnosticDetector = {
  key: 'repeated-failed-tool-use',
  findingType: 'repetition-no-progress',
  stage: 'verification',

  evaluate(ctx: DetectorContext): Observation[] {
    const conversation = ctx.trajectory;
    const nodes = conversation.events
      .filter((node) => EXECUTION_NODE_KINDS.has(node.kind))
      .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));

    const runs = collectFailureRuns(nodes);
    const observations: Observation[] = [];

    for (const run of runs) {
      const anchor = representativeEvent(run.nodes) ?? run.nodes[0]!;
      const lastFailure = run.nodes[run.nodes.length - 1]!;
      const recovery = assessRecovery(lastFailure, {
        trajectory: conversation,
        ...(lastFailure.sequence !== null ? { afterSequence: lastFailure.sequence } : {}),
      });
      observations.push(
        buildObservation(conversation, {
          detectorKey: repeatedFailedToolUseDetector.key,
          categoryKey: repeatedFailedToolUseDetector.findingType,
          stage: repeatedFailedToolUseDetector.stage,
          signature: signatureToken(`repeated_failure:${run.toolName}`),
          severity: run.nodes.length >= 3 ? 'high' : 'medium',
          title: `Agent repeatedly used failing tool ${run.toolName}`,
          summary: `${run.nodes.length} failed outputs were observed for the same tool across repeated attempts.`,
          basis: `The agent retried ${run.toolName} after structurally failed results ${run.nodes.length} times without a successful same-tool outcome.`,
          evidenceRefs: run.nodes.map((node) => eventRef(conversation, node)),
          anchorNode: anchor,
          recovered: recovery.recovered,
          metadata: {
            failureCount: run.nodes.length,
            recoveryType: recovery.recoveryType,
          },
        }),
      );
    }

    return observations;
  },
};

/**
 * Group same-tool structurally-failed outcomes into retry runs.
 *
 * Assistant narration, reasoning spans and other-tool activity do not reset a
 * retry chain: they are not a successful outcome for the failing operation. An
 * explicit structured `ok` result for the same tool closes the current run; a
 * later failure starts a new run. This makes grouping depend on attempt
 * structure rather than the number of projected sequence positions between
 * failures.
 */
function collectFailureRuns(nodes: readonly DiagnosticTrajectoryEvent[]): FailureRun[] {
  const runs: FailureRun[] = [];
  const active = new Map<string, DiagnosticTrajectoryEvent[]>();
  // Call markers that have a paired result event must not close a run on their
  // own status: the paired result decides the outcome. A status-only execute
  // span (e.g. dsh `traceContent: summary`) has no result counterpart and is a
  // complete outcome itself.
  const resultCallIds = new Set(
    nodes
      .filter((node) => node.kind === 'tool_result' && node.toolCallId)
      .map((node) => node.toolCallId as string),
  );

  const close = (toolName: string, group: DiagnosticTrajectoryEvent[]) => {
    if (group.length >= MIN_FAILURES) runs.push({ toolName, nodes: group });
  };

  for (const node of nodes) {
    const toolName = node.toolName;
    if (!toolName) continue;
    const failed = node.status === 'error' || node.kind === 'error';
    if (failed) {
      const current = active.get(toolName);
      if (current) current.push(node);
      else active.set(toolName, [node]);
      continue;
    }

    const pairedResult = node.toolCallId ? resultCallIds.has(node.toolCallId) : false;
    const isSuccessOutcome = node.status === 'ok' && (node.kind === 'tool_result' || !pairedResult);
    if (isSuccessOutcome) {
      const current = active.get(toolName);
      if (current) {
        close(toolName, current);
        active.delete(toolName);
      }
    }
  }

  for (const [toolName, group] of active) close(toolName, group);
  return runs;
}
