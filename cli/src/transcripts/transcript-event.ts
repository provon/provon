import type { JsonValue } from '@provon/telemetry-schema/json';
import { sanitizeTranscriptText, type TranscriptSanitizationOptions } from './sanitization.js';
import type {
  AgentTranscriptEvent,
  AgentTranscriptEventKind,
  AgentTranscriptLifecycleType,
  AgentTranscriptRole,
  AgentTranscriptTokenUsage,
} from './transcript.js';

export interface TranscriptEventContext {
  filePath?: string;
  sanitization?: TranscriptSanitizationOptions;
}

export interface TranscriptEventInput {
  id: string;
  recordKey?: string | null;
  parentId: string | null;
  kind: AgentTranscriptEventKind;
  lifecycleType?: AgentTranscriptLifecycleType | null;
  role: AgentTranscriptRole | null;
  timestampMs: number | null;
  text: string | null;
  toolName?: string | null;
  toolCallId?: string | null;
  toolArguments?: JsonValue | null;
  toolResult?: JsonValue | null;
  status?: 'ok' | 'error' | 'unset';
  cwd: string | null;
  model: string | null;
  requestId: string | null;
  version: string | null;
  attributes: Record<string, JsonValue>;
  usage: AgentTranscriptTokenUsage;
  lineNumber: number;
  context: TranscriptEventContext;
}

export function buildTranscriptEvent(input: TranscriptEventInput): AgentTranscriptEvent {
  return {
    id: input.id,
    recordKey: input.recordKey ?? null,
    parentId: input.parentId,
    kind: input.kind,
    lifecycleType: input.lifecycleType ?? null,
    role: input.role,
    timestampMs: input.timestampMs,
    text: input.text ? sanitizeTranscriptText(input.text, input.context.sanitization) : null,
    toolName: input.toolName ?? null,
    toolCallId: input.toolCallId ?? null,
    toolArguments: input.toolArguments ?? null,
    toolResult: input.toolResult ?? null,
    status: input.status ?? 'unset',
    model: input.model,
    requestId: input.requestId,
    cwd: input.cwd,
    version: input.version,
    location: {
      ...(input.context.filePath ? { path: input.context.filePath } : {}),
      line: input.lineNumber,
    },
    attributes: input.attributes,
    usage: input.usage,
  };
}

/**
 * Deterministic base for timestamps when neither the records nor the caller
 * provide a usable time. File-backed callers pass the transcript file time;
 * this constant keeps re-projection of the same timeless input identical.
 */
export const DETERMINISTIC_TRANSCRIPT_BASE_MS = 1;

export function normalizeTranscriptEvents(
  events: readonly AgentTranscriptEvent[],
  defaults: {
    cwd?: string | null;
    version?: string | null;
    fallbackTimestampMs?: number;
  } = {},
): {
  events: AgentTranscriptEvent[];
  startedAtMs: number;
  endedAtMs: number;
} {
  const baseEvents = events.map((event) => ({
    ...event,
    // Adapters that do not distinguish a line key from the item id use the
    // stable event id as the record identity; Claude supplies the line key.
    recordKey: event.recordKey ?? event.id,
    cwd: event.cwd ?? defaults.cwd ?? null,
    version: event.version ?? defaults.version ?? null,
  }));
  const knownTimes: Array<number | null> = baseEvents.map((event) =>
    isUsableTimestamp(event.timestampMs) ? event.timestampMs : null,
  );
  const nowMs = defaults.fallbackTimestampMs ?? DETERMINISTIC_TRANSCRIPT_BASE_MS;
  const firstKnownIndex = knownTimes.findIndex((value) => value !== null);
  let synthesizedBefore: number;
  if (firstKnownIndex >= 0) {
    const missingBefore = knownTimes
      .slice(0, firstKnownIndex)
      .filter((value) => value === null).length;
    synthesizedBefore = Math.max(1, knownTimes[firstKnownIndex]! - missingBefore);
  } else {
    synthesizedBefore = Math.max(1, Math.floor(nowMs));
  }

  // Host transcripts that omit timestamps (Cursor, ZCode temp snapshots,
  // synthetic TRAE/Hermes turns) still need a positive, ordered time base so
  // spans never land at epoch zero. Real timestamps are always preserved.
  let previousTime: number | null = null;
  const normalizedEvents = baseEvents.map((event, index) => {
    const known = knownTimes[index] ?? null;
    if (known !== null) {
      previousTime = known;
      return event;
    }
    const timestampMs = previousTime !== null ? previousTime + 1 : synthesizedBefore + index;
    previousTime = timestampMs;
    return { ...event, timestampMs };
  });

  const eventTimes = normalizedEvents
    .map((event) => event.timestampMs)
    .filter((value): value is number => isUsableTimestamp(value));
  const startedAtMs =
    eventTimes.length > 0 ? Math.min(...eventTimes) : Math.max(1, Math.floor(nowMs));
  const endedAtMs = eventTimes.length > 0 ? Math.max(...eventTimes) : startedAtMs;

  return {
    events: normalizedEvents,
    startedAtMs,
    endedAtMs,
  };
}

function isUsableTimestamp(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export function timestampMsFromValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value > 1_000_000_000_000) return Math.floor(value);
    if (value > 1_000_000_000) return Math.floor(value * 1000);
    return Math.max(0, Math.floor(value));
  }
  if (typeof value !== 'string' || value.length === 0) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function roleFromValue(value: string | null): AgentTranscriptRole | null {
  if (value === 'system' || value === 'user' || value === 'assistant' || value === 'tool') {
    return value;
  }
  return null;
}

export function objectField(
  record: Record<string, unknown> | null,
  key: string,
): Record<string, unknown> | null {
  const value = record?.[key];
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function objectFieldOrEmpty(
  record: Record<string, unknown> | null,
  key: string,
): Record<string, unknown> {
  return objectField(record, key) ?? {};
}

export function stringField(record: Record<string, unknown> | null, key: string): string | null {
  const value = record?.[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function booleanField(record: Record<string, unknown> | null, key: string): boolean | null {
  const value = record?.[key];
  return typeof value === 'boolean' ? value : null;
}

export function integerField(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

export function firstIntegerField(
  record: Record<string, unknown>,
  keys: readonly string[],
): number | null {
  for (const key of keys) {
    const value = integerField(record, key);
    if (value !== null) return value;
  }
  return null;
}

export function assignString(
  target: Record<string, JsonValue>,
  key: string,
  value: string | null,
): void {
  if (value) target[key] = value;
}

export function assignUserAttributes(
  target: Record<string, JsonValue>,
  record: Record<string, unknown>,
): void {
  assignString(target, 'user.id', firstStringField(record, ['user.id', 'userId', 'user_id']));
  assignString(
    target,
    'user.email',
    firstStringField(record, ['user.email', 'userEmail', 'email']),
  );
  assignString(
    target,
    'user.full_name',
    firstStringField(record, ['user.full_name', 'userFullName', 'fullName']),
  );
  assignString(target, 'user.name', firstStringField(record, ['user.name', 'userName', 'name']));
  assignString(target, 'user.hash', firstStringField(record, ['user.hash', 'userHash']));
  const roles = record['user.roles'] ?? record.userRoles ?? record.roles;
  if (Array.isArray(roles) && roles.every((role) => typeof role === 'string')) {
    target['user.roles'] = roles;
  }
}

export function mergeAttributes(
  target: Record<string, JsonValue>,
  source: Record<string, JsonValue>,
): void {
  for (const [key, value] of Object.entries(source)) target[key] = value;
}

function firstStringField(record: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return null;
}
