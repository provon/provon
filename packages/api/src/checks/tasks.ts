import {
  hashCheckRunJobId,
  hashCheckRunScopeKey,
  hashBackfillJobId,
  hashBackfillScopeKey,
  hashBackfillRevision,
} from '@provon/checks/identities';
import type { CheckRuleRun } from '@provon/checks/rules/runs';
import type { ConversationActivityCursor } from '@provon/observability/conversation/evidence-query-service';

export const CHECK_RULE_ANALYSIS_KIND = 'check.rule';
export const CHECK_RULE_BACKFILL_KIND = 'check.backfill';

interface CheckTaskIdentity {
  id: string;
  scopeKey: string;
  revision: string;
  projectId: string;
  availableAt: number;
  createdAt: number;
}

export interface CheckRunTask extends CheckTaskIdentity, CheckRuleRun {
  kind: typeof CHECK_RULE_ANALYSIS_KIND;
}

export interface CheckBackfillTask extends CheckTaskIdentity {
  kind: typeof CHECK_RULE_BACKFILL_KIND;
  backfillId: string;
  ruleId: string;
  window: { startMs: number; endMs: number };
  cursor: ConversationActivityCursor | null;
  maxConversations: number;
  scannedConversations: number;
  runsCreated: number;
  page: number;
}

/** A closed set of tasks the check application actually executes. */
export type CheckTask = CheckRunTask | CheckBackfillTask;

export interface CheckDispatchOutcome {
  scheduled: boolean;
  supersededJobs?: CheckTask[];
}

export interface CheckTaskDispatcher {
  dispatch(task: CheckTask): Promise<CheckDispatchOutcome>;
  status?(scopeKey: string, revision: string): Promise<CheckTaskProgress | null>;
}

export interface CheckTaskProgress {
  status: 'pending' | 'in_progress' | 'failed' | 'superseded';
  error: string | null;
}

const MAX_ID_LIST_LENGTH = 512;
const MAX_SNAPSHOT_REF_LENGTH = 1_024;
const MAX_REVISION_LENGTH = 256;

export function normalizeIds(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort();
}

export function createCheckRunTask(
  input: Omit<CheckRuleRun, 'ruleIds' | 'traceIds'> & {
    ruleIds: readonly string[];
    traceIds: readonly string[];
    availableAt: number;
    createdAt: number;
  },
): CheckRunTask {
  const task: CheckRunTask = {
    ...input,
    kind: CHECK_RULE_ANALYSIS_KIND,
    id: hashCheckRunJobId(input.projectId, input.conversationId, input.revision),
    scopeKey: hashCheckRunScopeKey(input.projectId, input.conversationId),
    ruleIds: normalizeIds(input.ruleIds),
    traceIds: normalizeIds(input.traceIds),
    evidenceSnapshotRef: input.evidenceSnapshotRef.trim(),
    evidenceSnapshotRevision: input.evidenceSnapshotRevision.trim(),
  };
  if (task.ruleIds.length === 0) throw new Error('check rule ids are required');
  if (!isCheckTask(task)) throw new Error('Invalid check run task.');
  return task;
}

export function createCheckBackfillTask(input: {
  backfillId: string;
  projectId: string;
  ruleId: string;
  startMs: number;
  endMs: number;
  maxConversations: number;
  createdAt: number;
}): CheckBackfillTask {
  const revision = backfillRevision(input.backfillId, 0, null);
  const task: CheckBackfillTask = {
    kind: CHECK_RULE_BACKFILL_KIND,
    backfillId: input.backfillId,
    ruleId: input.ruleId,
    projectId: input.projectId,
    id: hashBackfillJobId(input.backfillId, revision),
    scopeKey: hashBackfillScopeKey(input.projectId, CHECK_RULE_BACKFILL_KIND, input.backfillId),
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
  if (!isCheckTask(task)) throw new Error('Invalid check backfill task.');
  return task;
}

export function continueCheckBackfill(
  task: CheckBackfillTask,
  input: {
    cursor: ConversationActivityCursor;
    scannedConversations: number;
    runsCreated: number;
    createdAt: number;
  },
): CheckBackfillTask {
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
  if (!isCheckTask(next)) throw new Error('Invalid check backfill continuation.');
  return next;
}

/** Validate every persisted/queued field before narrowing an unknown message. */
export function isCheckTask(value: unknown): value is CheckTask {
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
    case CHECK_RULE_ANALYSIS_KIND:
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
    case CHECK_RULE_BACKFILL_KIND:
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
