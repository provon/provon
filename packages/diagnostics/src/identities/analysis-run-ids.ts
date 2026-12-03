/**
 * Run-semantics identities for diagnostics: analysis jobs, backfill tasks,
 * activity snapshots, and telemetry analysis spans.
 *
 * The diagnostics domain owns the identity rules for "one rule analysis run"
 * and "one backfill page"; the API application layer only supplies business
 * parts (project, conversation, revision, rule set) and never assembles prefixes
 * or digests itself. Every derived identity stays deterministic: equal inputs
 * rerun to the same job key and revision key, keeping idempotency and
 * claim-and-steal semantics stable.
 */
import { hashDiagnosticsId } from './derived.js';
import { createDiagnosticsId } from './generated.js';

/** Normalize an id list: trim, drop empties, dedupe, sort lexicographically (matches existing scheduling semantics). */
function normalizeIdList(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort();
}

/** Rule analysis job identity (prefix `diagnostic.rule-job`; separators are stripped during normalization). */
export function hashDiagnosticRunJobId(
  projectId: string,
  conversationId: string,
  revision: string,
): string {
  return hashDiagnosticsId('dgrj', [projectId, conversationId, revision]);
}

/** Reusable scope key for a rule analysis run (prefix `diagnostic.rule-scope`) used by concurrency claim lookups. */
export function hashDiagnosticRunScopeKey(projectId: string, conversationId: string): string {
  return hashDiagnosticsId('dgrc', [projectId, conversationId]);
}

/** Backfill job identity (prefix `conversation-backfill-job`); continued pages reuse the same formula. */
export function hashBackfillJobId(backfillId: string, revision: string): string {
  return hashDiagnosticsId('dgbj', [backfillId, revision]);
}

/** Backfill task scope key (prefix `conversation-backfill-scope`). */
export function hashBackfillScopeKey(
  projectId: string,
  backfillKind: string,
  backfillId: string,
): string {
  return hashDiagnosticsId('dgbs', [projectId, backfillKind, backfillId]);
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
  return hashDiagnosticsId('dgbv', [
    backfillId,
    String(page),
    cursor ? String(cursor.lastActivityAt) : 'start',
    cursor?.conversationId ?? 'start',
  ]);
}

/** Backfill request identity (prefix `diagnostic-backfill`) binding project, rule, and idempotency request key. */
export function hashDiagnosticBackfillRequestId(
  projectId: string,
  ruleId: string,
  requestKey: string,
): string {
  return hashDiagnosticsId('dgdb', [projectId, ruleId, requestKey]);
}

/** Backfill idempotency request key (generated identity, prefix `backfill-request`); used by the app layer when no key was supplied. */
export function createDiagnosticBackfillRequestKey(): string {
  return createDiagnosticsId('dgbq');
}

/** Batch analysis revision key (prefix `diagnostic-revision`): snapshot revision + rule-set revision + policy version. */
export function hashAnalysisRevisionKey(
  snapshotRevision: string,
  ruleSetRevision: string,
  policyVersion: string,
): string {
  return hashDiagnosticsId('dgrv', [snapshotRevision, ruleSetRevision, policyVersion]);
}

/** Rule-set revision key (prefix `diagnostic-rule-set`); the input is stable JSON of the normalized rule list. */
export function hashDiagnosticRuleSetRevision(normalizedRulesJson: string): string {
  return hashDiagnosticsId('dgrs', [normalizedRulesJson]);
}

/** Conversation activity snapshot key input. */
export interface ActivitySnapshotIdentityInput {
  readonly conversationId: string;
  readonly lastActivityAt: number;
  readonly traceIds: readonly string[];
}

/** Conversation activity snapshot key (prefix `activity`); trace ids are normalized internally, so caller order does not matter. */
export function hashConversationActivitySnapshotKey(input: ActivitySnapshotIdentityInput): string {
  return hashDiagnosticsId('dgac', [
    input.conversationId,
    String(input.lastActivityAt),
    ...normalizeIdList(input.traceIds),
  ]);
}

/** Analysis-run telemetry span identity (prefix `analysis-span`): job, trace, and attempt number. */
export function hashAnalysisSpanId(jobId: string, traceId: string, attempt: string): string {
  return hashDiagnosticsId('dgas', [jobId, traceId, attempt]);
}

/** Analysis target identity (prefix `analysis-target`): normalized rule id list. */
export function hashAnalysisTargetKey(ruleIds: readonly string[]): string {
  return hashDiagnosticsId('dgat', normalizeIdList(ruleIds));
}
