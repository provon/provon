/**
 * Conversation-anchored preview text for trace and conversation list views.
 *
 * `input_preview` and `output_preview` answer one question: what did the user
 * ask, and what did they get back. This module decides which single message
 * fills each of them.
 *
 * One rule covers every capture path (Gateway, OTLP instrumentation, agent
 * transcripts):
 *
 *   Input  = the last user message that still carries text once tool results
 *            and injected context are removed.
 *   Output = the last assistant message that still carries text once tool
 *            calls are removed.
 *
 * Anchoring both ends to the last meaningful message keeps them on the same
 * turn. Gateway and OTLP requests replay the whole history in one payload, so
 * the last user message is the current ask rather than an opening line; a
 * transcript session spreads turns across spans, so the last user message is
 * the newest turn, which pairs with the terminal answer instead of quoting a
 * question that was answered long ago.
 *
 * This module is browser-safe and free of store, SQL, or runtime dependencies.
 */

/** Retention budget for the preview columns. */
export const TRACE_IO_PREVIEW_MAX_CHARS = 2_000;

export type TraceIoRole = 'user' | 'assistant';

/**
 * Prefixes used by agent frameworks to inject machine context as a user turn.
 *
 * These arrive with `role: "user"` but were never typed by a person, so they
 * must not win the "last user message" selection.
 */
const INJECTED_USER_PREFIXES = [
  '<environment_context>',
  '<user_instructions>',
  '<permissions instructions>',
  '<turn_context>',
  '<system-reminder>',
] as const;

/** Content parts that carry a tool result rather than authored text. */
const TOOL_RESULT_PART_TYPES = new Set([
  'tool_result',
  'tool_call_response',
  'function_call_output',
]);

/** Content parts that carry a tool invocation rather than authored text. */
const TOOL_CALL_PART_TYPES = new Set(['tool_call', 'tool_use', 'function_call']);

/**
 * Content parts that carry the model's private reasoning.
 *
 * Reasoning is not the answer. A preview that concatenates it buries the reply
 * the user actually received behind several lines of deliberation, so it is
 * excluded from both sides. The trace detail view still renders it.
 */
const REASONING_PART_TYPES = new Set([
  'reasoning',
  'thinking',
  'redacted_thinking',
  'reasoning_content',
]);

/** Message fields that carry reasoning alongside `content`. */
const REASONING_FIELDS = ['reasoning_content', 'thinking_content', 'reasoning', 'thinking'];

/**
 * Resolve one side of a span's GenAI content to its preview text.
 *
 * `values` is tried in order so callers can pass a preferred structured source
 * followed by rawer fallbacks; the first non-empty one wins. Returns null when
 * content is absent or withheld, which the list renders as an empty cell.
 */
export function traceIoPreview(
  role: TraceIoRole,
  values: readonly unknown[],
  options: { retained?: boolean } = {},
): string | null {
  if (options.retained === false) return null;

  const value = values.find((candidate) => !isEmptyValue(candidate));
  if (value === undefined) return null;

  const message = lastMeaningfulMessage(role, value);
  if (message) return clamp(message);

  const toolResult = role === 'user' ? lastToolResultText(value) : null;
  if (toolResult) return clamp(toolResult);

  const payload = readablePayloadText(value);
  return payload ? clamp(payload) : null;
}

/**
 * Text of the last message of `role` that a person would recognize as content,
 * or null when the payload is not a message list or carries only plumbing.
 */
export function lastMeaningfulMessage(role: TraceIoRole, value: unknown): string | null {
  const messages = messageList(value);
  if (messages === null) return null;

  let selected: string | null = null;
  for (const message of messages) {
    if (messageRole(message) !== role) continue;
    const text = readableContent(role, message);
    if (text) selected = text;
  }
  return selected;
}

/**
 * Readable text of one message, or null when it only carries tool plumbing or
 * reasoning.
 */
function readableContent(role: TraceIoRole, message: Record<string, unknown>): string | null {
  const excluded = role === 'user' ? TOOL_RESULT_PART_TYPES : TOOL_CALL_PART_TYPES;
  const segments: string[] = [];

  for (const part of contentParts(message)) {
    if (typeof part === 'string') {
      if (part.trim()) segments.push(part);
      continue;
    }
    if (!isRecord(part)) continue;

    const type = stringField(part, 'type');
    if (type && (excluded.has(type) || REASONING_PART_TYPES.has(type))) continue;
    if (isRecord(part['function']) || part['tool_calls'] !== undefined) continue;
    // A part with no type but a reasoning field is reasoning, not an answer.
    if (!type && REASONING_FIELDS.some((field) => stringField(part, field))) continue;

    const text = stringField(part, 'text') ?? stringField(part, 'content');
    if (text?.trim()) segments.push(text);
  }

  const text = normalizeWhitespace(segments.join('\n'));
  if (!text) return null;
  if (role === 'user' && isInjectedUserText(text)) return null;
  return text;
}

/** Normalize the several shapes a message's content arrives in. */
function contentParts(message: Record<string, unknown>): unknown[] {
  const content = message['content'];
  if (typeof content === 'string') return [content];
  if (Array.isArray(content)) return content;

  const parts = message['parts'];
  if (Array.isArray(parts)) return parts;

  const text = message['text'];
  if (typeof text === 'string') return [text];

  return [];
}

function lastToolResultText(value: unknown): string | null {
  const messages = messageList(value);
  if (messages === null) return null;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    const role = messageRole(message);
    if (role !== 'user' && role !== 'tool') continue;
    for (const part of [...contentParts(message)].reverse()) {
      if (!isRecord(part)) continue;
      const type = stringField(part, 'type');
      if (type && !TOOL_RESULT_PART_TYPES.has(type)) continue;
      const text = readablePayloadText(part['content'] ?? part['result'] ?? part['output']);
      if (text) return text;
    }
  }
  return null;
}

/**
 * Longest readable string inside an arbitrary payload.
 *
 * Non-conforming instrumentation sends plain objects rather than messages.
 * Serializing the whole object fills the cell with syntax, so the longest
 * string leaf is used instead — it is almost always the prompt or the answer.
 *
 * Reasoning keys are skipped during the walk. Deliberation is usually longer
 * than the reply it produced, so without this the "longest leaf" heuristic
 * reliably picks the thinking over the answer.
 */
function readablePayloadText(value: unknown): string | null {
  if (typeof value === 'string') return normalizeWhitespace(value) || null;
  if (value === null || value === undefined) return null;

  let longest = '';
  const visit = (node: unknown, depth: number): void => {
    if (depth > 6) return;
    if (typeof node === 'string') {
      if (node.length > longest.length) longest = node;
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    if (isRecord(node)) {
      if (REASONING_PART_TYPES.has(stringField(node, 'type') ?? '')) return;
      for (const [key, item] of Object.entries(node)) {
        if (REASONING_FIELDS.includes(key)) continue;
        visit(item, depth + 1);
      }
    }
  };
  visit(value, 0);

  return normalizeWhitespace(longest) || null;
}

function messageList(value: unknown): Record<string, unknown>[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter(isRecord);
}

function messageRole(message: Record<string, unknown>): string | null {
  return stringField(message, 'role');
}

function isInjectedUserText(text: string): boolean {
  const head = text.trimStart();
  return INJECTED_USER_PREFIXES.some((prefix) => head.startsWith(prefix));
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function clamp(value: string): string {
  return value.length > TRACE_IO_PREVIEW_MAX_CHARS
    ? value.slice(0, TRACE_IO_PREVIEW_MAX_CHARS)
    : value;
}

function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return true;
  return Array.isArray(value) && value.length === 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}
