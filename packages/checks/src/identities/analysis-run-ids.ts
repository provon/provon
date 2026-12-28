/**
 * Run-semantics identities for checks: analysis jobs, backfill tasks,
 * activity snapshots, and telemetry analysis spans.
 *
 * The checks domain owns the identity rules for "one rule analysis run"
 * and "one backfill page"; the API application layer only supplies business
 * parts (project, conversation, revision, rule set) and never assembles prefixes
 * or digests itself. Every derived identity stays deterministic: equal inputs
 * rerun to the same job key and revision key, keeping idempotency and
 * claim-and-steal semantics stable.
 */
import { hashChecksId } from './derived.js';
import { createChecksId } from './generated.js';

/** Normalize an id list: trim, drop empties, dedupe, sort lexicographically (matches existing scheduling semantics). */
function normalizeIdList(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort();
}

/** Rule analysis job identity (prefix `check.rule-job`; separators are stripped during normalization). */
export function hashCheckRunJobId(
  projectId: string,
  conversationId: string,
  revision: string,
): string {
  return hashChecksId('ckrj', [projectId, conversationId, revision]);
}

/** Reusable scope key for a rule analysis run (prefix `check.rule-scope`) used by concurrency claim lookups. */
export function hashCheckRunScopeKey(projectId: string, conversationId: string): string {
  return hashChecksId('ckrc', [projectId, conversationId]);
}

/** Backfill job identity (prefix `conversation-backfill-job`); continued pages reuse the same formula. */
export function hashBackfillJobId(backfillId: string, revision: string): string {
  return hashChecksId('ckbj', [backfillId, revision]);
}

/** Backfill task scope key (prefix `conversation-backfill-scope`). */
export function hashBackfillScopeKey(
  projectId: string,
  backfillKind: string,
  backfillId: string,
): string {
  return hashChecksId('ckbs', [projectId, backfillKind, backfillId]);
}

/** Minimal backfill cursor shape so the identity module does not depend on outer task types. */
export interface BackfillCursorRef {
  readonly lastActivityAt: number;
  readonly conversationId: string;
}

/**
 * Backfill revision key (prefix `conversation-backfill-revision`); on the first
 * page without a cursor both cursor parts equal `start`, preserving the
 * historical revision progression order.
 */
export function hashBackfillRevision(
  backfillId: string,
  page: number,
  cursor: BackfillCursorRef | null,
): string {
  return hashChecksId('ckbv', [
    backfillId,
    String(page),
    cursor ? String(cursor.lastActivityAt) : 'start',
    cursor?.conversationId ?? 'start',
  ]);
}

/** Backfill request identity (prefix `check-backfill`) binding project, rule, and idempotency request key. */
export function hashCheckBackfillRequestId(
  projectId: string,
  ruleId: string,
  requestKey: string,
): string {
  return hashChecksId('ckdb', [projectId, ruleId, requestKey]);
}

/** Backfill idempotency request key (generated identity, prefix `backfill-request`); used by the app layer when no key was supplied. */
export function createCheckBackfillRequestKey(): string {
  return createChecksId('ckbq');
}

/** Batch analysis revision key (prefix `check-revision`): snapshot revision + rule-set revision + policy version. */
export function hashAnalysisRevisionKey(
  snapshotRevision: string,
  ruleSetRevision: string,
  policyVersion: string,
): string {
  return hashChecksId('ckrv', [snapshotRevision, ruleSetRevision, policyVersion]);
}

/** Rule-set revision key (prefix `check-rule-set`); the input is stable JSON of the normalized rule list. */
export function hashCheckRuleSetRevision(normalizedRulesJson: string): string {
  return hashChecksId('ckrs', [normalizedRulesJson]);
}

/** Conversation activity snapshot key input. */
export interface ActivitySnapshotIdentityInput {
  readonly conversationId: string;
  readonly lastActivityAt: number;
  readonly traceIds: readonly string[];
}

/** Conversation activity snapshot key (prefix `activity`); trace ids are normalized internally, so caller order does not matter. */
export function hashConversationActivitySnapshotKey(input: ActivitySnapshotIdentityInput): string {
  return hashChecksId('ckac', [
    input.conversationId,
    String(input.lastActivityAt),
    ...normalizeIdList(input.traceIds),
  ]);
}

/** Analysis-run telemetry span identity (prefix `analysis-span`): job, trace, and attempt number. */
export function hashAnalysisSpanId(jobId: string, traceId: string, attempt: string): string {
  return hashChecksId('ckas', [jobId, traceId, attempt]);
}

/** Analysis target identity (prefix `analysis-target`): normalized rule id list. */
export function hashAnalysisTargetKey(ruleIds: readonly string[]): string {
  return hashChecksId('ckat', normalizeIdList(ruleIds));
}
