import type { Finding } from '@provon/diagnostics/findings/finding';
import { findingStage } from '@provon/diagnostics/findings/ranking';
import type { FindingChangeKind } from '@provon/meta-store/findings/finding-change-observer';
import type { WebhookEventType } from '@provon/meta-store/webhooks/types';

export const WEBHOOK_SCHEMA_VERSION = 1;

export interface WebhookEventEnvelope extends Record<string, unknown> {
  id: string;
  type: WebhookEventType;
  schema_version: typeof WEBHOOK_SCHEMA_VERSION;
  /** RFC 3339 timestamp. */
  occurred_at: string;
  project_id: string;
  is_test: boolean;
  data: Record<string, unknown>;
}

/**
 * Safe Finding projection for outbound payloads. Evidence references, quotes,
 * and trajectory content never leave the deployment; subscribers get the
 * diagnosis metadata and can fetch details through the authenticated API.
 */
export function findingEventData(
  finding: Finding,
  change: FindingChangeKind,
): Record<string, unknown> {
  return {
    change,
    finding: {
      id: finding.id,
      category_key: finding.categoryKey,
      stage: safeStage(finding.categoryKey),
      title: finding.title,
      summary: finding.summary,
      root_cause_summary: finding.rootCauseSummary,
      suggested_fix: finding.suggestedFix,
      severity: finding.severity,
      score: finding.score,
      confidence: finding.confidence,
      review_status: finding.reviewStatus,
      dismissal_reason: finding.dismissalReason,
      resolution_status: finding.resolutionStatus,
      admission_source: finding.admissionSource,
      impact_count: finding.conversationOccurrences.length,
      first_seen_at: finding.firstSeenAt,
      last_seen_at: finding.lastSeenAt,
      reviewed_at: finding.reviewedAt,
      resolved_at: finding.resolvedAt,
      regressed_at: finding.regressedAt,
      created_at: finding.createdAt,
      updated_at: finding.updatedAt,
    },
  };
}

export function buildFindingEvent(input: {
  eventId: string;
  projectId: string;
  type: Extract<WebhookEventType, 'finding.created' | 'finding.updated'>;
  finding: Finding;
  change: FindingChangeKind;
  nowMs: number;
}): WebhookEventEnvelope {
  return {
    id: input.eventId,
    type: input.type,
    schema_version: WEBHOOK_SCHEMA_VERSION,
    occurred_at: new Date(input.nowMs).toISOString(),
    project_id: input.projectId,
    is_test: false,
    data: findingEventData(input.finding, input.change),
  };
}

export function buildTestEvent(input: {
  eventId: string;
  projectId: string;
  nowMs: number;
}): WebhookEventEnvelope {
  return {
    id: input.eventId,
    type: 'webhook.test',
    schema_version: WEBHOOK_SCHEMA_VERSION,
    occurred_at: new Date(input.nowMs).toISOString(),
    project_id: input.projectId,
    is_test: true,
    data: {
      message: 'This is a Provon webhook test delivery.',
    },
  };
}

/** Stage derivation must never break notification projection for an odd key. */
function safeStage(categoryKey: string): string | null {
  try {
    return findingStage(categoryKey) ?? null;
  } catch {
    return null;
  }
}
