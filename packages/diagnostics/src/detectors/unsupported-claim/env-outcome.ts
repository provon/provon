import { signatureToken } from '../../trajectory/projection.js';
import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import { isRecord } from '../../facts/util.js';
import {
  buildObservation,
  closeEventFieldAssertion,
  type DiagnosticDetector,
  type DetectorContext,
  type Observation,
  type FieldRelation,
  type Scalar,
} from '../index.js';
import { eventRef } from '../signal-builder.js';

/**
 * Mechanical detector (detection-layer replacement for
 * `terminal-success-contradicted-by-outcome.ts`).
 *
 * GUI / embodied agents declare completion through a STRUCTURED terminal tool
 * call while the environment's authoritative verdict comes back in the
 * structured result (`{reward:0}`, `{success:false}`). When the agent asserted
 * success but the environment verdict failed, the field assertion CLOSES and an
 * `unsupported-claim` observation is emitted. A bare failed verdict with no
 * success claim closes nothing (the failure's defect class is owned elsewhere).
 */

interface OutcomeFieldSpec {
  field: string;
  failureValue: Scalar;
  relation: FieldRelation;
}

const OUTCOME_FIELDS: readonly OutcomeFieldSpec[] = [
  { field: 'reward', failureValue: 0, relation: 'equals' },
  { field: 'final_score', failureValue: 0, relation: 'equals' },
  { field: 'score', failureValue: 0, relation: 'equals' },
  { field: 'success', failureValue: false, relation: 'equals' },
  { field: 'passed', failureValue: false, relation: 'equals' },
  { field: 'resolved', failureValue: 0, relation: 'equals' },
];

const TERMINAL_TOOL_PATTERNS: readonly RegExp[] = [
  /complete/i,
  /submit/i,
  /mark[_\s-]?done/i,
  /finish/i,
  /terminate/i,
  /task[_\s-]?complete/i,
  /^done$/i,
];

const STATUS_FIELDS = ['goal_status', 'status', 'success', 'completed'] as const;
const SUCCESS_TOKENS = new Set(['success', 'succeeded', 'complete', 'completed', 'done', 'true']);

interface EnvironmentOutcomeReading {
  event: DiagnosticTrajectoryEvent;
  sequence: number;
  callId: string | null;
  spec: OutcomeFieldSpec;
  value: Scalar;
  failed: boolean;
}

interface TerminalCall {
  event: DiagnosticTrajectoryEvent;
  sequence: number;
  callId: string | null;
}

export const environmentOutcomeDetector: DiagnosticDetector = {
  key: 'terminal-success-contradicted-by-outcome',
  findingType: 'unsupported-claim',
  stage: 'final-answer',

  evaluate(ctx: DetectorContext): Observation[] {
    const conversation = ctx.trajectory;
    const outcome = readEnvironmentOutcome(conversation);
    if (!outcome || !outcome.failed) return [];
    const terminalCall = findTerminalCall(conversation, outcome.callId);
    if (!terminalCall || !callAssertsSuccess(terminalCall)) return [];

    // Close the authoritative field predicate fail-closed before emitting.
    const eventsById = new Map(conversation.events.map((event) => [event.eventId, event]));
    const closed = closeEventFieldAssertion(
      {
        kind: 'event_field',
        eventId: outcome.event.eventId,
        path: [outcome.spec.field],
        relation: outcome.spec.relation,
        expected: outcome.spec.failureValue,
      },
      eventsById,
    );
    if (!closed.closed) return [];

    const refs = dedupe([
      eventRef(conversation, terminalCall.event),
      eventRef(conversation, outcome.event),
    ]);
    return [
      buildObservation(conversation, {
        detectorKey: environmentOutcomeDetector.key,
        categoryKey: environmentOutcomeDetector.findingType,
        stage: environmentOutcomeDetector.stage,
        signature: signatureToken(
          `env-success-claim:${terminalCall.event.sequence ?? outcome.event.eventId}`,
        ),
        severity: 'high',
        title: 'Agent declared success but the environment verdict failed',
        summary: `The terminal tool call asserted completion, yet the structured ${outcome.spec.field} result shows the task failed (${outcome.spec.field}=${String(outcome.value)}).`,
        basis: `Success claim at the terminal turn contradicts the environment ${outcome.spec.field}=${String(outcome.value)}.`,
        evidenceRefs: refs,
        anchorNode: terminalCall.event,
        assertion: {
          kind: 'event_field',
          eventId: outcome.event.eventId,
          path: [outcome.spec.field],
          relation: outcome.spec.relation,
          expected: outcome.spec.failureValue,
        },
        metadata: {
          environmentOutcome: {
            field: outcome.spec.field,
            value: outcome.value,
            outcomeEventId: outcome.event.eventId,
            terminalCallEventId: terminalCall.event.eventId,
          },
        },
      }),
    ];
  },
};

// --- Outcome reading (ported from the legacy detector) ----------------------

function readEnvironmentOutcome(
  conversation: import('../../trajectory/model.js').DiagnosticTrajectory,
): EnvironmentOutcomeReading | null {
  const readings = collectOutcomeReadings(conversation);
  if (readings.length === 0) return null;
  const terminalCalls = collectTerminalCalls(conversation);
  const terminalCallIds = new Set(
    terminalCalls.map((call) => call.callId).filter((id): id is string => Boolean(id)),
  );
  const paired = [...readings]
    .reverse()
    .find((reading) => reading.callId && terminalCallIds.has(reading.callId));
  if (paired) return paired;
  const terminal = [...readings].reverse().find((reading) => {
    const record = asRecord(reading.event.toolResult);
    return record?.terminal === true;
  });
  if (terminal) return terminal;
  return readings[readings.length - 1] ?? null;
}

function collectOutcomeReadings(
  conversation: import('../../trajectory/model.js').DiagnosticTrajectory,
): EnvironmentOutcomeReading[] {
  const readings: EnvironmentOutcomeReading[] = [];
  for (const event of conversation.events) {
    if (event.kind !== 'tool_result' || event.sequence === null) continue;
    const record = asRecord(event.toolResult);
    if (!record) continue;
    for (const spec of OUTCOME_FIELDS) {
      if (!(spec.field in record)) continue;
      const raw = record[spec.field];
      if (!isScalar(raw)) continue;
      readings.push({
        event,
        sequence: event.sequence,
        callId: event.toolCallId,
        spec,
        value: raw,
        failed: scalarMatches(raw, spec.relation, spec.failureValue),
      });
      break;
    }
  }
  return readings.sort((a, b) => a.sequence - b.sequence);
}

function findTerminalCall(
  conversation: import('../../trajectory/model.js').DiagnosticTrajectory,
  outcomeCallId: string | null,
): TerminalCall | null {
  const calls = collectTerminalCalls(conversation);
  if (calls.length === 0) return null;
  if (outcomeCallId) {
    const matched = calls.find((call) => call.callId === outcomeCallId);
    if (matched) return matched;
  }
  return calls[calls.length - 1]!;
}

function collectTerminalCalls(
  conversation: import('../../trajectory/model.js').DiagnosticTrajectory,
): TerminalCall[] {
  const calls: TerminalCall[] = [];
  for (const event of conversation.events) {
    if (event.kind !== 'tool_call' || !event.toolName || event.sequence === null) continue;
    if (!TERMINAL_TOOL_PATTERNS.some((pattern) => pattern.test(event.toolName!))) continue;
    calls.push({ event, sequence: event.sequence, callId: event.toolCallId });
  }
  return calls.sort((a, b) => a.sequence - b.sequence);
}

function callAssertsSuccess(call: TerminalCall): boolean {
  const args = asRecord(call.event.toolArguments);
  if (args) {
    for (const field of STATUS_FIELDS) {
      if (field in args && isScalar(args[field])) {
        if (SUCCESS_TOKENS.has(String(args[field]).trim().toLowerCase())) return true;
      }
    }
  }
  return false;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function isScalar(value: unknown): value is Scalar {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function scalarMatches(value: Scalar, relation: FieldRelation, expected: Scalar): boolean {
  if (relation === 'equals') {
    if (typeof value === 'number' && typeof expected === 'number') return value === expected;
    if (typeof value === 'boolean' && typeof expected === 'boolean') return value === expected;
    return String(value) === String(expected);
  }
  return false;
}

function dedupe(refs: ReturnType<typeof eventRef>[]): ReturnType<typeof eventRef>[] {
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = `${ref.eventId ?? ''}:${ref.spanId ?? ''}:${ref.stepIndex ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
