import {
  hashDiagnosticRunJobId,
  hashDiagnosticRunScopeKey,
  hashBackfillJobId,
  hashBackfillScopeKey,
  hashBackfillRevision,
} from '@provon/diagnostics/identities';
import type { DiagnosticRuleRun } from '@provon/diagnostics/rules/runs';
import type { ConversationActivityCursor } from '@provon/observability/conversation/evidence-query-service';

export const DIAGNOSTIC_RULE_ANALYSIS_KIND = 'diagnostic.rule';
export const DIAGNOSTIC_RULE_BACKFILL_KIND = 'diagnostic.backfill';

interface DiagnosticTaskIdentity {
  id: string;
  scopeKey: string;
  revision: string;
  projectId: string;
  availableAt: number;
  createdAt: number;
}

export interface DiagnosticRunTask extends DiagnosticTaskIdentity, DiagnosticRuleRun {
  kind: typeof DIAGNOSTIC_RULE_ANALYSIS_KIND;
}

export interface DiagnosticBackfillTask extends DiagnosticTaskIdentity {
  kind: typeof DIAGNOSTIC_RULE_BACKFILL_KIND;
  backfillId: string;
  ruleId: string;
  window: { startMs: number; endMs: number };
  cursor: ConversationActivityCursor | null;
  maxConversations: number;
  scannedConversations: number;
  runsCreated: number;
  page: number;
}

/** A closed set of tasks the diagnostic application actually executes. */
export type DiagnosticTask = DiagnosticRunTask | DiagnosticBackfillTask;

export interface DiagnosticDispatchOutcome {
  scheduled: boolean;
  supersededJobs?: DiagnosticTask[];
}

export interface DiagnosticTaskDispatcher {
  dispatch(task: DiagnosticTask): Promise<DiagnosticDispatchOutcome>;
  status?(scopeKey: string, revision: string): Promise<DiagnosticTaskProgress | null>;
}

export interface DiagnosticTaskProgress {
  status: 'pending' | 'in_progress' | 'failed' | 'superseded';
  error: string | null;
}

const MAX_ID_LIST_LENGTH = 512;
const MAX_SNAPSHOT_REF_LENGTH = 1_024;
const MAX_REVISION_LENGTH = 256;

export function normalizeIds(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort();
}

export function createDiagnosticRunTask(
  input: Omit<DiagnosticRuleRun, 'ruleIds' | 'traceIds'> & {
    ruleIds: readonly string[];
    traceIds: readonly string[];
    availableAt: number;
    createdAt: number;
  },
): DiagnosticRunTask {
  const task: DiagnosticRunTask = {
    ...input,
    kind: DIAGNOSTIC_RULE_ANALYSIS_KIND,
    id: hashDiagnosticRunJobId(input.projectId, input.conversationId, input.revision),
    scopeKey: hashDiagnosticRunScopeKey(input.projectId, input.conversationId),
    ruleIds: normalizeIds(input.ruleIds),
    traceIds: normalizeIds(input.traceIds),
    evidenceSnapshotRef: input.evidenceSnapshotRef.trim(),
    evidenceSnapshotRevision: input.evidenceSnapshotRevision.trim(),
  };
  if (task.ruleIds.length === 0) throw new Error('diagnostic rule ids are required');
  if (!isDiagnosticTask(task)) throw new Error('Invalid diagnostic run task.');
  return task;
}

export function createDiagnosticBackfillTask(input: {
  backfillId: string;
  projectId: string;
  ruleId: string;
  startMs: number;
  endMs: number;
  maxConversations: number;
  createdAt: number;
}): DiagnosticBackfillTask {
  const revision = backfillRevision(input.backfillId, 0, null);
  const task: DiagnosticBackfillTask = {
    kind: DIAGNOSTIC_RULE_BACKFILL_KIND,
    backfillId: input.backfillId,
    ruleId: input.ruleId,
    projectId: input.projectId,
    id: hashBackfillJobId(input.backfillId, revision),
    scopeKey: hashBackfillScopeKey(
      input.projectId,
      DIAGNOSTIC_RULE_BACKFILL_KIND,
      input.backfillId,
    ),
    revision,
    window: { startMs: input.startMs, endMs: input.endMs },
    cursor: null,
    maxConversations: input.maxConversations,
    scannedConversations: 0,
    runsCreated: 0,
    page: 0,
    availableAt: input.createdAt,
    createdAt: input.createdAt,
  };
  if (!isDiagnosticTask(task)) throw new Error('Invalid diagnostic backfill task.');
  return task;
}

export function continueDiagnosticBackfill(
  task: DiagnosticBackfillTask,
  input: {
    cursor: ConversationActivityCursor;
    scannedConversations: number;
    runsCreated: number;
    createdAt: number;
  },
): DiagnosticBackfillTask {
  const page = task.page + 1;
  const revision = backfillRevision(task.backfillId, page, input.cursor);
  const next = {
    ...task,
    ...input,
    id: hashBackfillJobId(task.backfillId, revision),
    revision,
    page,
    availableAt: input.createdAt,
  };
  if (!isDiagnosticTask(next)) throw new Error('Invalid diagnostic backfill continuation.');
  return next;
}

/** Validate every persisted/queued field before narrowing an unknown message. */
export function isDiagnosticTask(value: unknown): value is DiagnosticTask {
  if (!isRecord(value)) return false;
  if (
    !nonemptyString(value.id) ||
    !nonemptyString(value.scopeKey) ||
    !nonemptyString(value.projectId) ||
    !boundedString(value.revision, MAX_REVISION_LENGTH) ||
    !finiteNumber(value.availableAt) ||
    !finiteNumber(value.createdAt)
  )
    return false;
  switch (value.kind) {
    case DIAGNOSTIC_RULE_ANALYSIS_KIND:
      return (
        nonemptyString(value.conversationId) &&
        isIdList(value.ruleIds, false) &&
        isIdList(value.traceIds, true) &&
        finiteNumber(value.activityWatermark) &&
        boundedString(value.evidenceSnapshotRef, MAX_SNAPSHOT_REF_LENGTH) &&
        boundedString(value.evidenceSnapshotRevision, MAX_REVISION_LENGTH) &&
        (value.origin === 'automatic' ||
          value.origin === 'backfill' ||
          value.origin === 'on_demand') &&
        (value.backfillId === undefined || nonemptyString(value.backfillId))
      );
    case DIAGNOSTIC_RULE_BACKFILL_KIND:
      return (
        nonemptyString(value.backfillId) &&
        nonemptyString(value.ruleId) &&
        isRecord(value.window) &&
        finiteNumber(value.window.startMs) &&
        finiteNumber(value.window.endMs) &&
        value.window.startMs < value.window.endMs &&
        (value.cursor === null ||
          (isRecord(value.cursor) &&
            finiteNumber(value.cursor.lastActivityAt) &&
            nonemptyString(value.cursor.conversationId))) &&
        positiveInteger(value.maxConversations) &&
        nonnegativeInteger(value.scannedConversations) &&
        value.scannedConversations <= value.maxConversations &&
        nonnegativeInteger(value.runsCreated) &&
        nonnegativeInteger(value.page)
      );
    default:
      return false;
  }
}

function backfillRevision(
  backfillId: string,
  page: number,
  cursor: ConversationActivityCursor | null,
): string {
  return hashBackfillRevision(backfillId, page, cursor);
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function nonemptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
function boundedString(value: unknown, max: number): value is string {
  return nonemptyString(value) && value.length <= max;
}
function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
function nonnegativeInteger(value: unknown): value is number {
  return finiteNumber(value) && Number.isInteger(value) && value >= 0;
}
function positiveInteger(value: unknown): value is number {
  return nonnegativeInteger(value) && value > 0;
}
function isIdList(value: unknown, allowEmpty: boolean): value is string[] {
  return (
    Array.isArray(value) &&
    (allowEmpty || value.length > 0) &&
    value.length <= MAX_ID_LIST_LENGTH &&
    value.every(nonemptyString)
  );
}
