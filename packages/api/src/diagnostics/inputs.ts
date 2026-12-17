import {
  FINDING_DISMISSAL_REASONS,
  FINDING_RESOLUTION_STATUSES,
  FINDING_REVIEW_STATUSES,
  FINDING_SEVERITIES,
  type FindingResolutionStatus,
  type FindingReviewStatus,
  type FindingSeverity,
} from '@provon/diagnostics/types';
import {
  FINDING_WORK_ITEM_PROVIDERS,
  type FindingWorkItemProvider,
} from '@provon/diagnostics/work-items';
import type { FindingListCursor, UpdateFindingInput } from '@provon/diagnostics/findings/store';
import {
  FINDING_QUEUES,
  FINDING_TRACKERS,
  type FindingQueue,
  type FindingTracker,
} from '@provon/diagnostics/findings/store';
import { FINDING_STAGES, type FindingStage } from '@provon/diagnostics/taxonomy/finding-types';
import { jsonErrorResponse } from '../http/hono/responses.js';
import { isRecord } from '../http/request/payload.js';
import type { DiagnosticRuleDryRunMessage } from './rule-dry-run.js';

/**
 * Request parsing and validation for the diagnostics endpoints.
 *
 * Every parser follows the `Response`-as-error convention documented in
 * `http/request/payload.ts`: it returns the parsed value on success, or the
 * `Response` to send on failure. Callers must check `instanceof Response`.
 */

export const MAX_LIST_LIMIT = 500;
export const MAX_BACKFILL_CONVERSATIONS = 100_000;
export const MAX_RULE_DRY_RUN_MESSAGES = 60;
export const MAX_RULE_DRY_RUN_TOTAL_CHARS = 20_000;

const DRY_RUN_MESSAGE_ROLES = ['user', 'assistant', 'tool', 'system'] as const;

export function parseFindingQueue(value: string | undefined): FindingQueue | undefined | Response {
  return parseEnum(value, FINDING_QUEUES);
}

export function parseFindingStages(
  value: string | undefined,
): FindingStage[] | undefined | Response {
  return parseEnumList(value, FINDING_STAGES, 'stage');
}

export function parseFindingTrackers(
  value: string | undefined,
): FindingTracker[] | undefined | Response {
  return parseEnumList(value, FINDING_TRACKERS, 'tracker');
}

export function parseFindingSeverities(
  value: string | undefined,
): FindingSeverity[] | undefined | Response {
  return parseEnumList(value, FINDING_SEVERITIES, 'severity');
}

export function parseFindingSearchText(value: string | undefined): string | undefined | Response {
  const searchText = value?.trim();
  if (!searchText) return undefined;
  if (searchText.length > 200) {
    return jsonErrorResponse(400, 'INVALID_FILTER', 'search must be at most 200 characters.');
  }
  return searchText;
}

function parseEnumList<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  field: string,
): T[] | undefined | Response {
  if (!value) return undefined;
  const parsed = value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  const invalid = parsed.find((entry) => !(allowed as readonly string[]).includes(entry));
  if (invalid) {
    return jsonErrorResponse(
      400,
      'INVALID_FILTER',
      `Unsupported ${field} filter value: ${invalid}`,
    );
  }
  return parsed.length > 0 ? [...new Set(parsed as T[])] : undefined;
}

export function parseEnum<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
): T | undefined | Response {
  if (value === undefined || value === '') return undefined;
  if ((allowed as readonly string[]).includes(value)) return value as T;
  return jsonErrorResponse(400, 'INVALID_FILTER', `Unsupported filter value: ${value}`);
}

/**
 * Parse a comma-separated severity filter, dropping unknown values so a stale
 * UI cannot hard-fail the request (matches the trace `level` parser's leniency).
 */
export function parseFindingSeverityList(value: string | undefined): FindingSeverity[] | undefined {
  if (!value) return undefined;
  const parsed = value
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry): entry is FindingSeverity =>
      (FINDING_SEVERITIES as readonly string[]).includes(entry),
    );
  return parsed.length > 0 ? [...new Set(parsed)] : undefined;
}

export function parseMinDiagnosticScore(value: string | undefined): number | undefined | Response {
  if (value === undefined || value === '') return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    return jsonErrorResponse(400, 'INVALID_FILTER', 'minDiagnosticScore must be between 0 and 1.');
  }
  return parsed;
}

export function parseMinConfidence(value: string | undefined): number | undefined | Response {
  if (value === undefined || value === '') return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    return jsonErrorResponse(400, 'INVALID_FILTER', 'minConfidence must be between 0 and 1.');
  }
  return parsed;
}

export function parseTimestamp(
  value: string | undefined,
  field: string,
): number | undefined | Response {
  if (value === undefined || value === '') return undefined;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return jsonErrorResponse(400, 'INVALID_FILTER', `${field} must be a non-negative timestamp.`);
  }
  return parsed;
}

export function parseLimit(value: string | undefined): number | undefined | Response {
  if (value === undefined || value === '') return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIST_LIMIT) {
    return jsonErrorResponse(
      400,
      'INVALID_FILTER',
      `limit must be between 1 and ${MAX_LIST_LIMIT}.`,
    );
  }
  return parsed;
}

export function parseFindingCursor(value: string | undefined): FindingListCursor | null | Response {
  const normalized = value?.trim();
  if (!normalized) return null;
  const [rawRegression, rawSeverity, rawImpact, rawLastSeenAt, rawId, ...extra] =
    normalized.split('\t');
  const regressionPriority = Number(rawRegression);
  const severityRank = Number(rawSeverity);
  const impactCount = Number(rawImpact);
  const lastSeenAt = Number(rawLastSeenAt);
  const id = rawId ? decodeURIComponentSafe(rawId) : '';
  if (
    extra.length > 0 ||
    !Number.isSafeInteger(regressionPriority) ||
    regressionPriority < 0 ||
    !Number.isSafeInteger(severityRank) ||
    severityRank < 0 ||
    !Number.isSafeInteger(impactCount) ||
    impactCount < 0 ||
    !Number.isSafeInteger(lastSeenAt) ||
    lastSeenAt < 0 ||
    !id
  ) {
    return jsonErrorResponse(400, 'INVALID_FILTER', 'Invalid Finding cursor.');
  }
  return { regressionPriority, severityRank, impactCount, lastSeenAt, id };
}

export function encodeFindingCursor(cursor: FindingListCursor): string {
  return [
    cursor.regressionPriority,
    cursor.severityRank,
    cursor.impactCount,
    cursor.lastSeenAt,
    encodeURIComponent(cursor.id),
  ].join('\t');
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return '';
  }
}

export function parseFindingUpdate(
  payload: Record<string, unknown>,
): UpdateFindingInput | Response {
  if (payload.reviewStatus !== undefined && payload.resolutionStatus !== undefined) {
    return jsonErrorResponse(
      400,
      'INVALID_REQUEST',
      'Update review status and resolution status in separate requests.',
    );
  }
  const input: UpdateFindingInput = {};
  if (payload.reviewStatus !== undefined) {
    if (
      typeof payload.reviewStatus !== 'string' ||
      !(FINDING_REVIEW_STATUSES as readonly string[]).includes(payload.reviewStatus)
    ) {
      return jsonErrorResponse(400, 'INVALID_REVIEW_STATUS', 'Unsupported finding review status.');
    }
    input.reviewStatus = payload.reviewStatus as FindingReviewStatus;
    if (input.reviewStatus === 'dismissed') {
      if (
        typeof payload.dismissalReason !== 'string' ||
        !(FINDING_DISMISSAL_REASONS as readonly string[]).includes(payload.dismissalReason)
      ) {
        return jsonErrorResponse(
          400,
          'INVALID_DISMISSAL_REASON',
          `dismissalReason must be one of: ${FINDING_DISMISSAL_REASONS.join(', ')}.`,
        );
      }
      input.dismissalReason = payload.dismissalReason as UpdateFindingInput['dismissalReason'];
      input.resolutionStatus = 'unresolved';
      input.resolvedAt = null;
    }
  }
  if (payload.resolutionStatus !== undefined) {
    if (
      typeof payload.resolutionStatus !== 'string' ||
      !(FINDING_RESOLUTION_STATUSES as readonly string[]).includes(payload.resolutionStatus) ||
      (payload.resolutionStatus !== 'resolved' && payload.resolutionStatus !== 'unresolved')
    ) {
      return jsonErrorResponse(
        400,
        'INVALID_RESOLUTION_STATUS',
        'Manual resolution status must be resolved or unresolved.',
      );
    }
    input.resolutionStatus = payload.resolutionStatus as FindingResolutionStatus;
    input.resolvedAt = payload.resolutionStatus === 'resolved' ? Date.now() : null;
    if (payload.resolutionStatus === 'resolved') input.reviewStatus = 'confirmed';
  }
  if (Object.keys(input).length === 0) {
    return jsonErrorResponse(400, 'INVALID_REQUEST', 'No supported fields to update.');
  }
  return input;
}

export function parseWorkItemCreate(
  payload: Record<string, unknown>,
): { provider: FindingWorkItemProvider; destination: Record<string, string> } | Response {
  if (
    typeof payload.provider !== 'string' ||
    !(FINDING_WORK_ITEM_PROVIDERS as readonly string[]).includes(payload.provider)
  ) {
    return jsonErrorResponse(
      400,
      'INVALID_WORK_ITEM_PROVIDER',
      `provider must be one of: ${FINDING_WORK_ITEM_PROVIDERS.join(', ')}.`,
    );
  }
  if (payload.destination !== undefined && !isRecord(payload.destination)) {
    return jsonErrorResponse(
      400,
      'INVALID_WORK_ITEM_DESTINATION',
      'destination must be an object.',
    );
  }
  const destination: Record<string, string> = {};
  for (const [key, value] of Object.entries(payload.destination ?? {})) {
    if (typeof value !== 'string') {
      return jsonErrorResponse(
        400,
        'INVALID_WORK_ITEM_DESTINATION',
        `destination.${key} must be a string.`,
      );
    }
    if (key.trim() && value.trim()) destination[key.trim()] = value.trim();
  }
  return {
    provider: payload.provider as FindingWorkItemProvider,
    destination,
  };
}

export function parseOnDemandRuleRun(
  payload: Record<string, unknown>,
): { conversationId: string; lastActivityAt: number; traceIds?: string[] } | Response {
  if (typeof payload.conversationId !== 'string' || !payload.conversationId.trim()) {
    return jsonErrorResponse(
      400,
      'INVALID_DIAGNOSTIC_RUN',
      'conversationId must be a non-empty string.',
    );
  }
  if (typeof payload.lastActivityAt !== 'number' || !Number.isFinite(payload.lastActivityAt)) {
    return jsonErrorResponse(400, 'INVALID_DIAGNOSTIC_RUN', 'lastActivityAt must be a number.');
  }
  if (
    payload.traceIds !== undefined &&
    (!Array.isArray(payload.traceIds) || payload.traceIds.some((id) => typeof id !== 'string'))
  ) {
    return jsonErrorResponse(
      400,
      'INVALID_DIAGNOSTIC_RUN',
      'traceIds must be an array of strings.',
    );
  }
  return {
    conversationId: payload.conversationId.trim(),
    lastActivityAt: payload.lastActivityAt,
    ...(payload.traceIds ? { traceIds: payload.traceIds as string[] } : {}),
  };
}

export function parseRuleBackfill(
  payload: Record<string, unknown>,
): { startMs: number; endMs: number; maxConversations?: number } | Response {
  if (
    typeof payload.startMs !== 'number' ||
    !Number.isFinite(payload.startMs) ||
    payload.startMs < 0
  ) {
    return jsonErrorResponse(
      400,
      'INVALID_BACKFILL_WINDOW',
      'startMs must be a non-negative number.',
    );
  }
  if (typeof payload.endMs !== 'number' || !Number.isFinite(payload.endMs) || payload.endMs < 0) {
    return jsonErrorResponse(
      400,
      'INVALID_BACKFILL_WINDOW',
      'endMs must be a non-negative number.',
    );
  }
  if (payload.startMs >= payload.endMs) {
    return jsonErrorResponse(400, 'INVALID_BACKFILL_WINDOW', 'startMs must be earlier than endMs.');
  }
  if (
    payload.maxConversations !== undefined &&
    (typeof payload.maxConversations !== 'number' ||
      !Number.isInteger(payload.maxConversations) ||
      payload.maxConversations < 1 ||
      payload.maxConversations > MAX_BACKFILL_CONVERSATIONS)
  ) {
    return jsonErrorResponse(
      400,
      'INVALID_BACKFILL_WINDOW',
      `maxConversations must be an integer between 1 and ${MAX_BACKFILL_CONVERSATIONS}.`,
    );
  }
  return {
    startMs: payload.startMs,
    endMs: payload.endMs,
    ...(payload.maxConversations !== undefined
      ? { maxConversations: payload.maxConversations }
      : {}),
  };
}

/**
 * Parse the tiny sample conversation for the deterministic rule dry-run.
 * Mirrors {@link parseRuleBackfill}: returns the validated messages or a
 * `Response` the route can send directly.
 */
export function parseRuleDryRun(
  payload: Record<string, unknown>,
): { messages: DiagnosticRuleDryRunMessage[] } | Response {
  const rawMessages = payload.messages;
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    return jsonErrorResponse(400, 'INVALID_RULE_DRY_RUN', 'messages must be a non-empty array.');
  }
  if (rawMessages.length > MAX_RULE_DRY_RUN_MESSAGES) {
    return jsonErrorResponse(
      400,
      'INVALID_RULE_DRY_RUN',
      `messages must contain at most ${MAX_RULE_DRY_RUN_MESSAGES} entries.`,
    );
  }

  const messages: DiagnosticRuleDryRunMessage[] = [];
  let totalChars = 0;
  for (const [index, raw] of rawMessages.entries()) {
    if (!isRecord(raw)) {
      return jsonErrorResponse(
        400,
        'INVALID_RULE_DRY_RUN',
        `messages[${index}] must be an object with role and content.`,
      );
    }
    if (
      typeof raw.role !== 'string' ||
      !(DRY_RUN_MESSAGE_ROLES as readonly string[]).includes(raw.role)
    ) {
      return jsonErrorResponse(
        400,
        'INVALID_RULE_DRY_RUN',
        `messages[${index}].role must be one of: ${DRY_RUN_MESSAGE_ROLES.join(', ')}.`,
      );
    }
    if (typeof raw.content !== 'string') {
      return jsonErrorResponse(
        400,
        'INVALID_RULE_DRY_RUN',
        `messages[${index}].content must be a string.`,
      );
    }
    totalChars += raw.content.length;
    messages.push({ role: raw.role as DiagnosticRuleDryRunMessage['role'], content: raw.content });
  }

  if (totalChars > MAX_RULE_DRY_RUN_TOTAL_CHARS) {
    return jsonErrorResponse(
      400,
      'INVALID_RULE_DRY_RUN',
      `Total message content must be at most ${MAX_RULE_DRY_RUN_TOTAL_CHARS} characters.`,
    );
  }

  return { messages };
}
