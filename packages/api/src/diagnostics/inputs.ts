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
import type {
  DiagnosticRuleConfiguration,
  SignalOverride,
} from '@provon/diagnostics/rules/definitions';
import {
  REVIEWER_DISCOVERY_POLICIES,
  type ReviewerDiscoveryPolicy,
} from '@provon/diagnostics/review/coverage';
import { BUILTIN_LEXICON_TABLES } from '@provon/diagnostics/lexicon';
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

/**
 * Request parsing and validation for the diagnostics endpoints.
 *
 * Every parser follows the `Response`-as-error convention documented in
 * `http/request/payload.ts`: it returns the parsed value on success, or the
 * `Response` to send on failure. Callers must check `instanceof Response`.
 */

export const MAX_LIST_LIMIT = 500;
export const MAX_BACKFILL_CONVERSATIONS = 100_000;

/** Locale packs a lexicon override may select (mirrors {@link LexiconLocale}). */
const LEXICON_LOCALES = ['en', 'zh', 'ja', 'es', 'shared'] as const;
/** All built-in lexicon table keys; extraTables must target one of these. */
const LEXICON_TABLE_KEYS: ReadonlySet<string> = new Set(
  BUILTIN_LEXICON_TABLES.map((table) => table.key),
);
/**
 * The detector-settings groups a rule configuration may override. The former
 * single group (sensitiveInformationDisclosure) was removed together with its
 * detector, so nothing is overridable anymore: an absent/empty
 * `detectorSettings` passes, any populated object is rejected.
 */
const CONFIGURABLE_DETECTOR_SETTING_GROUPS: readonly string[] = [];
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

export type DiagnosticRulePatch =
  | { kind: 'enabled'; enabled: boolean }
  | { kind: 'configuration'; configuration: DiagnosticRuleConfiguration };

export function parseRulePatch(payload: Record<string, unknown>): DiagnosticRulePatch | Response {
  if (typeof payload.enabled === 'boolean' && payload.configuration === undefined) {
    return { kind: 'enabled', enabled: payload.enabled };
  }
  if (payload.enabled === undefined && isRecord(payload.configuration)) {
    return parseRuleConfiguration(payload.configuration);
  }
  return jsonErrorResponse(
    400,
    'INVALID_DIAGNOSTIC_RULE',
    'Request must set either enabled or configuration.',
  );
}

function parseRuleConfiguration(
  configuration: Record<string, unknown>,
): DiagnosticRulePatch | Response {
  if (
    !Array.isArray(configuration.keywords) ||
    configuration.keywords.some((keyword) => typeof keyword !== 'string')
  ) {
    return jsonErrorResponse(
      400,
      'INVALID_DIAGNOSTIC_RULE',
      'configuration.keywords must be an array of strings.',
    );
  }
  if (typeof configuration.minSignalScore !== 'number') {
    return jsonErrorResponse(
      400,
      'INVALID_DIAGNOSTIC_RULE',
      'configuration.minSignalScore must be a number.',
    );
  }
  if (typeof configuration.minDiagnosticConfidence !== 'number') {
    return jsonErrorResponse(
      400,
      'INVALID_DIAGNOSTIC_RULE',
      'configuration.minDiagnosticConfidence must be a number.',
    );
  }
  if (configuration.reviewModel !== null && typeof configuration.reviewModel !== 'string') {
    return jsonErrorResponse(
      400,
      'INVALID_DIAGNOSTIC_RULE',
      'configuration.reviewModel must be a string or null.',
    );
  }
  if (
    configuration.reviewerDiscoveryPolicy === undefined ||
    typeof configuration.reviewerDiscoveryPolicy !== 'string' ||
    !(REVIEWER_DISCOVERY_POLICIES as readonly string[]).includes(
      configuration.reviewerDiscoveryPolicy,
    )
  ) {
    return jsonErrorResponse(
      400,
      'INVALID_DIAGNOSTIC_RULE',
      `configuration.reviewerDiscoveryPolicy must be one of: ${REVIEWER_DISCOVERY_POLICIES.join(', ')}.`,
    );
  }
  if (configuration.signalOverrides !== undefined && !isRecord(configuration.signalOverrides)) {
    return jsonErrorResponse(
      400,
      'INVALID_DIAGNOSTIC_RULE',
      'configuration.signalOverrides must be an object.',
    );
  }

  const lexicon = parseLexiconOverrides(configuration.lexicon);
  if (lexicon instanceof Response) return lexicon;

  const detectorSettings = parseDetectorSettings(configuration.detectorSettings);
  if (detectorSettings instanceof Response) return detectorSettings;

  const reviewerDiscoveryPolicy = configuration.reviewerDiscoveryPolicy as ReviewerDiscoveryPolicy;

  return {
    kind: 'configuration',
    configuration: {
      keywords: configuration.keywords,
      minSignalScore: configuration.minSignalScore,
      minDiagnosticConfidence: configuration.minDiagnosticConfidence,
      reviewModel: configuration.reviewModel,
      reviewerDiscoveryPolicy,
      signalOverrides:
        (configuration.signalOverrides as Partial<Record<string, SignalOverride>> | undefined) ??
        {},
      lexicon: lexicon ?? undefined,
      detectorSettings: detectorSettings ?? undefined,
    },
  };
}

// ---------------------------------------------------------------------------
// Lexicon & detector-settings validation
// ---------------------------------------------------------------------------

function invalidLexicon(message: string): Response {
  return jsonErrorResponse(400, 'INVALID_DIAGNOSTIC_RULE', message);
}

function invalidDetectorSettings(message: string): Response {
  return jsonErrorResponse(400, 'INVALID_DIAGNOSTIC_RULE', message);
}

/** Validate that a phrase compiles as a case-insensitive regex; return an error message or null. */
function validateRegexPhrase(phrase: string, where: string): string | null {
  try {
    new RegExp(phrase, 'i');
    return null;
  } catch (error) {
    return `${where} is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`;
  }
}

function parseLexiconOverrides(
  value: unknown,
): DiagnosticRuleConfiguration['lexicon'] | null | Response {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) {
    return invalidLexicon('configuration.lexicon must be an object.');
  }
  for (const key of Object.keys(value)) {
    if (key !== 'locales' && key !== 'disableBuiltinIds' && key !== 'extraTables') {
      return invalidLexicon(`configuration.lexicon.${key} is not a recognised field.`);
    }
  }

  const out: Record<string, unknown> = {};

  if (value.locales !== undefined) {
    if (
      !Array.isArray(value.locales) ||
      value.locales.some((l): l is string => typeof l !== 'string') ||
      !value.locales.every((l) => (LEXICON_LOCALES as readonly string[]).includes(l as string))
    ) {
      return invalidLexicon(
        `configuration.lexicon.locales must be an array of: ${LEXICON_LOCALES.join(', ')}.`,
      );
    }
    out.locales = value.locales;
  }

  if (value.disableBuiltinIds !== undefined) {
    if (
      !Array.isArray(value.disableBuiltinIds) ||
      value.disableBuiltinIds.some((id) => typeof id !== 'string')
    ) {
      return invalidLexicon('configuration.lexicon.disableBuiltinIds must be an array of strings.');
    }
    out.disableBuiltinIds = value.disableBuiltinIds;
  }

  if (value.extraTables !== undefined) {
    if (!isRecord(value.extraTables)) {
      return invalidLexicon('configuration.lexicon.extraTables must be an object.');
    }
    const tables: Record<string, unknown> = {};
    for (const [tableKey, patterns] of Object.entries(value.extraTables)) {
      if (!LEXICON_TABLE_KEYS.has(tableKey)) {
        return invalidLexicon(
          `configuration.lexicon.extraTables.${tableKey} is not a known lexicon table.`,
        );
      }
      if (!Array.isArray(patterns)) {
        return invalidLexicon(
          `configuration.lexicon.extraTables.${tableKey} must be an array of patterns.`,
        );
      }
      for (let i = 0; i < patterns.length; i += 1) {
        const at = `configuration.lexicon.extraTables.${tableKey}[${i}]`;
        const pattern = patterns[i];
        if (!isRecord(pattern)) {
          return invalidLexicon(`${at} must be an object with { id, phrase }.`);
        }
        if (typeof pattern.id !== 'string' || !pattern.id.trim()) {
          return invalidLexicon(`${at}.id must be a non-empty string.`);
        }
        if (typeof pattern.phrase !== 'string') {
          return invalidLexicon(`${at}.phrase must be a string.`);
        }
        const regexError = validateRegexPhrase(pattern.phrase, `${at}.phrase`);
        if (regexError) return invalidLexicon(regexError);
        if (
          pattern.locale !== undefined &&
          (typeof pattern.locale !== 'string' ||
            !(LEXICON_LOCALES as readonly string[]).includes(pattern.locale))
        ) {
          return invalidLexicon(`${at}.locale must be one of: ${LEXICON_LOCALES.join(', ')}.`);
        }
      }
      tables[tableKey] = patterns;
    }
    out.extraTables = tables;
  }

  return out as DiagnosticRuleConfiguration['lexicon'];
}

function parseDetectorSettings(
  value: unknown,
): DiagnosticRuleConfiguration['detectorSettings'] | null | Response {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) {
    return invalidDetectorSettings('configuration.detectorSettings must be an object.');
  }
  // No detector-settings groups are overridable anymore: only an absent/empty
  // object is accepted. Any populated group is rejected.
  for (const group of Object.keys(value)) {
    if (!CONFIGURABLE_DETECTOR_SETTING_GROUPS.includes(group)) {
      return invalidDetectorSettings(
        `configuration.detectorSettings.${group} is not a configurable detector setting. ` +
          'No detector settings are overridable in this build.',
      );
    }
  }
  return {};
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
