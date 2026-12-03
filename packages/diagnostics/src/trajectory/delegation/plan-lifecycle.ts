/**
 * Shared delegated-plan lifecycle reconstruction.
 *
 * Extracted from the plan-step-not-executed detector so the fact ledger and the
 * detector build ONE identical view of delegated tasks (declared handoff ->
 * aligned reply segment -> coverage assessment). There is deliberately no
 * second parser: both the ledger's PlanEntry rows and the detector's signals
 * read from this single reconstruction.
 */
import type { DiagnosticTrajectory, DiagnosticTrajectoryEvent } from '../model.js';
import type { DiagnosticEvidenceRef } from '../model.js';
import { normalizedText, dedupeEvidenceRefs } from '../projection.js';
import { evidenceRefForEventId, isEvidenceRef } from '../../detectors/signal-builder.js';
import {
  classifyTaskResponse,
  reconstructDelegatedTask,
  taskLifecycleKey,
  termCoverage,
  type DelegatedTask,
  type TaskResponseCategory,
} from './task-lifecycle.js';
import {
  DELEGATE_REPLY_RESULT_KINDS,
  isDelegationInstruction,
  isInvokeAgentSpan,
} from '../event-roles.js';
import { declaresNonCompletion } from '../answer-classification.js';
import type { DetectorEnvironment } from '../../detectors/types.js';

export type PlanStepSubmode =
  | 'missing_requested_fact'
  | 'action_log_only'
  | 'artifact_inspection_incomplete';

export interface PlanStepAssessment {
  missed: boolean;
  missingTerms: string[];
  reason: 'coverage-gap' | 'covered';
  responseCategory: TaskResponseCategory;
  submode: PlanStepSubmode;
  /** Objectively provable gap: action-log-only, zero reported data. */
  strongMechanical: boolean;
  /** Round is only initial navigation; not a proven omission when continued. */
  navigationStart: boolean;
  /** The delegatee itself declared the outcome was not obtained. */
  nonCompletionAcknowledged: boolean;
}

export interface AgentHandoff {
  eventId: string;
  sequence: number | null;
  targetParticipant: string;
  instruction: string | null;
  replySegmentEventIds: string[];
  firstResponseNegative: boolean;
}

export interface PlanLifecycle {
  lifecycleKey: string;
  handoff: AgentHandoff;
  task: DelegatedTask;
  assessment: PlanStepAssessment;
  evidenceRefs: DiagnosticEvidenceRef[];
}

export function buildPlanLifecycles(
  env: DetectorEnvironment,
  trajectory: DiagnosticTrajectory,
): PlanLifecycle[] {
  const events = trajectory.events;
  const settings = env.settings.delegatedTaskAssessment;
  const lifecycles: PlanLifecycle[] = [];

  for (const handoff of handoffsForTrajectory(env, trajectory, events)) {
    if (
      !handoff.instruction ||
      handoff.replySegmentEventIds.length === 0 ||
      handoff.firstResponseNegative
    ) {
      continue;
    }
    const task = reconstructDelegatedTask(
      env,
      handoff.instruction,
      settings.minKeyTerms,
      settings.maxKeyTerms,
    );
    if (!task) continue;
    const responseEvents = handoff.replySegmentEventIds
      .map((id) => traceEventById(events, id))
      .filter((value): value is DiagnosticTrajectoryEvent => value !== null);
    if (responseEvents.length === 0) continue;
    const assessment = assessPlanStep(env, responseEvents, task);
    const responseRefs = responseEvents
      .map((reply) => evidenceRefForEventId(trajectory, reply.eventId))
      .filter(isEvidenceRef);
    const handoffRef = evidenceRefForEventId(trajectory, handoff.eventId);
    const evidenceRefs = dedupeEvidenceRefs([...responseRefs, handoffRef].filter(isEvidenceRef));

    lifecycles.push({
      lifecycleKey: taskLifecycleKey(task, handoff.targetParticipant),
      handoff,
      task,
      assessment,
      evidenceRefs,
    });
  }
  return lifecycles;
}

function handoffsForTrajectory(
  env: DetectorEnvironment,
  trajectory: DiagnosticTrajectory,
  events: readonly DiagnosticTrajectoryEvent[],
): AgentHandoff[] {
  const callsByTarget = new Map<string, { label: string; events: DiagnosticTrajectoryEvent[] }>();
  for (const event of events.filter((item) => isInvokeAgentSpan(item))) {
    const label = event.participantName ?? event.participantId;
    if (!label) continue;
    const key = label.toLowerCase().replace(/\s+/g, ' ');
    const bucket = callsByTarget.get(key) ?? { label, events: [] };
    bucket.events.push(event);
    callsByTarget.set(key, bucket);
  }

  const callEventIds = new Set<string>();
  for (const { events: callEvents } of callsByTarget.values()) {
    for (const callEvent of callEvents) callEventIds.add(callEvent.eventId);
  }
  const repliesByTarget = new Map<string, DiagnosticTrajectoryEvent[]>();
  for (const event of events) {
    if (callEventIds.has(event.eventId) || isDelegationInstruction(event)) continue;
    if (!DELEGATE_REPLY_RESULT_KINDS.has(event.kind)) continue;
    const name = event.participantName ?? event.participantId ?? event.toolName;
    if (!name || !traceEventText(event).trim()) continue;
    const key = name.toLowerCase().replace(/\s+/g, ' ');
    const bucket = repliesByTarget.get(key) ?? [];
    bucket.push(event);
    repliesByTarget.set(key, bucket);
  }

  const handoffs: AgentHandoff[] = [];
  for (const [key, { label, events: calls }] of callsByTarget) {
    calls.sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
    const replies = (repliesByTarget.get(key) ?? [])
      .slice()
      .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
    const segments = splitIntoSegments(replies, calls.length);
    calls.forEach((call, index) => {
      const segment = segments[index] ?? [];
      handoffs.push({
        eventId: call.eventId,
        sequence: call.sequence,
        targetParticipant: label,
        instruction: call.inputPreview ?? call.content,
        replySegmentEventIds: segment.map((reply) => reply.eventId),
        firstResponseNegative: segment.some(
          (reply) =>
            reply.status === 'error' || env.lexicon.matches('negativeOutcome', reply.content ?? ''),
        ),
      });
    });
  }
  handoffs.sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
  return handoffs;
}

function splitIntoSegments<T>(items: readonly T[], count: number): T[][] {
  if (count <= 0) return [];
  const segments: T[][] = [];
  for (let k = 0; k < count; k += 1) {
    const start = Math.floor((k * items.length) / count);
    const end = Math.floor(((k + 1) * items.length) / count);
    segments.push(items.slice(start, Math.max(end, start)));
  }
  return segments;
}

function assessPlanStep(
  env: DetectorEnvironment,
  responseEvents: readonly DiagnosticTrajectoryEvent[],
  task: DelegatedTask,
): PlanStepAssessment {
  const settings = env.settings.delegatedTaskAssessment;
  const responseTextValue = normalizedText(responseEvents.map(traceEventText).join('\n'));
  const nonCompletionAcknowledged = declaresNonCompletion(responseTextValue, env.lexicon);
  const missingTerms = task.keyTerms.filter(
    (term) => termCoverage([term], responseTextValue) === 0,
  );
  const responseCategory = classifyTaskResponse(env, task, responseTextValue, {
    retrievalCoverage: settings.minTermCoverage,
    artifactCoverage: settings.artifactCoverage,
    actionLogCoverage: settings.actionLogCoverage,
  });
  const missingThreshold = Math.min(
    settings.missingTermCap,
    Math.max(1, Math.ceil(task.keyTerms.length * settings.missingTermRatio)),
  );
  const infoBearingTerms = task.keyTerms.filter((term) =>
    env.lexicon.matches('informationBearingTerms', term),
  );
  const actionOnly = responseCategory === 'action_log_only';
  const actionNarration = env.lexicon.matches('taskActionNarration', responseTextValue);
  const responseCarriesData = env.lexicon.matches('informationBearingTerms', responseTextValue);
  const accessBlocked =
    env.lexicon.matches('webAccessBlocked', responseTextValue) ||
    env.lexicon.matches('webChallenge', responseTextValue);
  const navigationStart =
    actionNarration && env.lexicon.matches('webNavigationStart', responseTextValue);
  const strongMechanical =
    actionOnly &&
    !responseCarriesData &&
    !accessBlocked &&
    (task.kind === 'information_retrieval' || task.kind === 'artifact_inspection');
  const missingRequestedContent =
    (responseCategory !== 'satisfied_answer' && missingTerms.length >= missingThreshold) ||
    (infoBearingTerms.length > 0 && !responseCarriesData);

  if (missingRequestedContent) {
    return {
      missed: true,
      missingTerms:
        infoBearingTerms.length > 0 && !responseCarriesData ? infoBearingTerms : missingTerms,
      reason: 'coverage-gap',
      responseCategory,
      submode: planStepSubmode(task, actionOnly || actionNarration),
      strongMechanical,
      navigationStart,
      nonCompletionAcknowledged,
    };
  }
  return covered(task);
}

function covered(task: DelegatedTask): PlanStepAssessment {
  return {
    missed: false,
    missingTerms: [],
    reason: 'covered',
    responseCategory: 'satisfied_answer',
    strongMechanical: false,
    navigationStart: false,
    nonCompletionAcknowledged: false,
    submode:
      task.kind === 'artifact_inspection'
        ? 'artifact_inspection_incomplete'
        : 'missing_requested_fact',
  };
}

function planStepSubmode(task: DelegatedTask, actionOnly: boolean): PlanStepSubmode {
  if (task.kind === 'artifact_inspection') return 'artifact_inspection_incomplete';
  return actionOnly ? 'action_log_only' : 'missing_requested_fact';
}

function traceEventById(
  events: readonly DiagnosticTrajectoryEvent[],
  eventId: string,
): DiagnosticTrajectoryEvent | null {
  return events.find((event) => event.eventId === eventId) ?? null;
}

function traceEventText(event: DiagnosticTrajectoryEvent | null): string {
  if (!event) return '';
  return normalizedText([event.title, event.content].filter(Boolean).join('\n'));
}
