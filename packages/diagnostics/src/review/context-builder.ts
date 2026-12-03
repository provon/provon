import type { DiagnosticTrajectory } from '../trajectory/model.js';
import type {
  CompressedTrajectoryContext,
  EvidenceFact,
  ReviewSignalView,
  SignalEvidenceLink,
  TaskCriteria,
} from './schema.js';
import { compressTrajectoryForReview } from './trajectory-context.js';
import { resolveEvidenceClosure } from './evidence-closure.js';
import { materializeEvidenceFact, DEFAULT_MAX_FACT_CHARS } from './fact-materialization.js';
import { buildTaskCriteria } from './task-criteria.js';

const MAX_GLOBAL_OPERATION_FACTS = 8;

export interface ReviewContextBuildResult {
  facts: EvidenceFact[];
  taskCriteria: TaskCriteria;
  trajectoryContext: CompressedTrajectoryContext;
  factIdsBySignal: Map<string, string[]>;
  evidenceLinks: SignalEvidenceLink[];
}

/** Merge per-signal closures with a bounded global trajectory context. */
export function buildReviewContext(
  signals: readonly ReviewSignalView[],
  trajectory: DiagnosticTrajectory,
): ReviewContextBuildResult | null {
  const closures = new Map<string, EvidenceFact[]>();
  for (const signal of signals) {
    const closure = resolveEvidenceClosure(signal, trajectory);
    if (closure !== null) closures.set(signal.signalId, closure);
  }

  const factByEventId = new Map<string, EvidenceFact>();
  for (const closure of closures.values()) {
    for (const fact of closure) {
      if (!factByEventId.has(fact.sourceEventId)) factByEventId.set(fact.sourceEventId, fact);
    }
  }
  for (const index of collectGlobalDiscoveryEventIndexes(trajectory)) {
    const eventId = trajectory.events[index]!.eventId;
    if (!factByEventId.has(eventId)) {
      factByEventId.set(
        eventId,
        materializeEvidenceFact(
          index,
          trajectory.events,
          { evidenceRole: 'boundary', polarity: 'neutral' },
          DEFAULT_MAX_FACT_CHARS,
        ),
      );
    }
  }
  if (factByEventId.size === 0) return null;

  const eventIndexById = new Map(
    trajectory.events.map((event, index) => [event.eventId, index] as const),
  );
  const facts = [...factByEventId.values()].sort(
    (left, right) =>
      (eventIndexById.get(left.sourceEventId) ?? Number.MAX_SAFE_INTEGER) -
      (eventIndexById.get(right.sourceEventId) ?? Number.MAX_SAFE_INTEGER),
  );
  const factIdsBySignal = new Map<string, string[]>();
  const evidenceLinks: SignalEvidenceLink[] = [];
  for (const [signalId, closure] of closures) {
    factIdsBySignal.set(
      signalId,
      closure.map((fact) => fact.factId),
    );
    for (const fact of closure) {
      evidenceLinks.push({
        signalId,
        factId: fact.factId,
        evidenceRole: fact.evidenceRole,
        polarity: fact.polarity,
      });
    }
  }

  const includedSignals = signals.filter((signal) => closures.has(signal.signalId));
  return {
    facts,
    taskCriteria: buildTaskCriteria(trajectory, facts),
    trajectoryContext: compressTrajectoryForReview(trajectory, includedSignals, facts),
    factIdsBySignal,
    evidenceLinks,
  };
}

function collectGlobalDiscoveryEventIndexes(trajectory: DiagnosticTrajectory): Set<number> {
  const events = trajectory.events;
  const indexes = new Set<number>();
  const add = (index: number | null | undefined) => {
    if (index !== null && index !== undefined && index >= 0 && index < events.length) {
      indexes.add(index);
    }
  };
  add(trajectory.goalEventIndex);
  events.forEach((event, index) => {
    if (event.kind === 'user_message' && event.content?.trim()) add(index);
  });
  add(trajectory.finalAnswerEventIndex);
  add(events.length - 1);
  add(events.length - 2);

  const lastOutputByParticipant = new Map<string, number>();
  events.forEach((event, index) => {
    if (!event.content) return;
    if (
      event.kind !== 'assistant_message' &&
      event.kind !== 'inference' &&
      event.kind !== 'span' &&
      event.kind !== 'error'
    ) {
      return;
    }
    const participant =
      event.participantId ?? event.participantName ?? event.traceId ?? event.source;
    lastOutputByParticipant.set(participant, index);
  });
  for (const index of lastOutputByParticipant.values()) add(index);

  const operationIndexes = events
    .map((event, index) => ({ event, index }))
    .filter(({ event }) => event.kind === 'tool_call' || event.kind === 'tool_result')
    .map(({ index }) => index)
    .slice(-MAX_GLOBAL_OPERATION_FACTS);
  for (const index of operationIndexes) add(index);
  events.forEach((event, index) => {
    if (event.kind === 'error' || event.status === 'error' || event.isNegativeResult) add(index);
  });
  return indexes;
}
