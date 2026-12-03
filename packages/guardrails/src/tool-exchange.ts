/**
 * Protocol-aware extraction of tool calls and tool results.
 *
 * Tool-related guardrails must check the same agent behaviour regardless of
 * which current mainstream wire protocol carries it:
 *
 * - chat-completions (OpenAI Chat Completions):
 *   calls  = assistant `messages[].tool_calls[].function`
 *   results = `messages[]` with `role: "tool"` (`tool_call_id`, `name`)
 * - responses (OpenAI Responses API):
 *   calls  = `input[]` items `type: "function_call"` (`name`, `arguments`, `call_id`)
 *   results = `input[]` items `type: "function_call_output"` (`call_id`, `output`)
 * - messages (Anthropic Messages):
 *   calls  = assistant content blocks `type: "tool_use"` (`id`, `name`, `input`)
 *   results = user content blocks `type: "tool_result"` (`tool_use_id`, `content`)
 *
 * The extractor decodes each shape into one neutral sequence and records the
 * structural location of every result so a rewriting rail can mask a value and
 * re-emit the same protocol without re-parsing free text.
 */

import type { GuardrailEndpoint } from './types.js';
import { isRecord } from './json.js';

export type ToolExchangeProtocol = GuardrailEndpoint;

/** A structural pointer to the wire node a tool result was decoded from. */
export type ToolResultLocation =
  | { kind: 'chat-message'; messageIndex: number }
  | { kind: 'responses-item'; itemIndex: number }
  | { kind: 'messages-block'; messageIndex: number; blockIndex: number };

export interface UnifiedToolCall {
  protocol: ToolExchangeProtocol;
  name: string;
  /** Arguments parsed into a value when JSON-decodable; otherwise the raw string. */
  argumentsValue: unknown;
  /** Raw arguments text exactly as carried on the wire. */
  argumentsText: string;
  /** Provider call-correlation id when the shape carries one. */
  callId: string | null;
  /** Container-entry index, for window-equivalent slicing. */
  entryIndex: number;
}

export interface UnifiedToolResult {
  protocol: ToolExchangeProtocol;
  /** Tool name when the protocol carries it beside the result (chat `name`). */
  name: string | null;
  /** Id correlating this result with its call. */
  callId: string | null;
  /** Result payload decoded to plain text. */
  text: string;
  /** Anthropic `tool_result.is_error`; other protocols cannot express it. */
  isError: boolean;
  location: ToolResultLocation;
  /** Container-entry index, for window-equivalent slicing. */
  entryIndex: number;
}

export interface ToolExchange {
  protocol: ToolExchangeProtocol;
  calls: UnifiedToolCall[];
  results: UnifiedToolResult[];
}

/**
 * Identify the protocol from body-shape markers. An Anthropic body without
 * `system` and without any tool blocks carries nothing tool-related, so the
 * rare chat/messages ambiguity on such bodies cannot change a guardrail
 * verdict.
 */
export function detectToolExchangeProtocol(
  body: Record<string, unknown> | null | undefined,
): ToolExchangeProtocol {
  if (Array.isArray(body?.input) || typeof body?.input === 'string') return 'responses';
  if (body?.system !== undefined) return 'messages';
  // `system` is optional on Anthropic requests, so a tool_use/tool_result
  // content block (types OpenAI chat never emits) is the body-only marker.
  if (hasAnthropicToolBlocks(body)) return 'messages';
  return 'chat-completions';
}

function hasAnthropicToolBlocks(body: Record<string, unknown> | null | undefined): boolean {
  const messages = Array.isArray(body?.messages) ? body!.messages.filter(isRecord) : [];
  return messages.some((message) => {
    const content = message.content;
    return (
      Array.isArray(content) &&
      content.some(
        (part) => isRecord(part) && (part.type === 'tool_use' || part.type === 'tool_result'),
      )
    );
  });
}

/**
 * Extract every tool call and result in document order. Malformed or partial
 * nodes are skipped, never fatal: a guardrail extractor must not throw over a
 * provider-shaped body it does not fully recognize. Callers that already know
 * the wire protocol pass it explicitly instead of relying on shape detection.
 */
export function extractToolExchange(
  body: Record<string, unknown> | null | undefined,
  protocol: ToolExchangeProtocol = detectToolExchangeProtocol(body),
): ToolExchange {
  const record = body ?? {};
  if (protocol === 'responses') return { protocol, ...extractResponses(record) };
  if (protocol === 'messages') return { protocol, ...extractMessages(record) };
  return { protocol, ...extractChatCompletions(record) };
}

/**
 * The last `windowEntries` container entries (messages or input items),
 * counted the same way across protocols so a single `windowMessages`
 * configuration means the same conversational reach everywhere.
 */
export function windowToolCalls(exchange: ToolExchange, windowEntries: number): UnifiedToolCall[] {
  if (windowEntries <= 0) return [];
  return exchange.calls.filter(
    (call) => call.entryIndex >= callEntryCutoff(exchange, windowEntries),
  );
}

export function windowToolResults(
  exchange: ToolExchange,
  windowEntries: number,
): UnifiedToolResult[] {
  if (windowEntries <= 0) return [];
  return exchange.results.filter(
    (result) => result.entryIndex >= resultEntryCutoff(exchange, windowEntries),
  );
}

function callEntryCutoff(exchange: ToolExchange, windowEntries: number): number {
  const total = exchange.calls.reduce((max, call) => Math.max(max, call.entryIndex + 1), 0);
  return Math.max(0, total - windowEntries);
}

function resultEntryCutoff(exchange: ToolExchange, windowEntries: number): number {
  const total = exchange.results.reduce((max, result) => Math.max(max, result.entryIndex + 1), 0);
  return Math.max(0, total - windowEntries);
}

/* ---------------- chat-completions ---------------- */

function extractChatCompletions(body: Record<string, unknown>): Omit<ToolExchange, 'protocol'> {
  const calls: UnifiedToolCall[] = [];
  const results: UnifiedToolResult[] = [];
  const messages = Array.isArray(body.messages) ? body.messages.filter(isRecord) : [];
  messages.forEach((message, messageIndex) => {
    if (message.role === 'assistant') {
      for (const rawCall of Array.isArray(message.tool_calls)
        ? message.tool_calls.filter(isRecord)
        : []) {
        const call = chatToolCall(rawCall, messageIndex);
        if (call) calls.push(call);
      }
    }
    if (message.role === 'tool') {
      results.push({
        protocol: 'chat-completions',
        name: stringField(message.name),
        callId: stringField(message.tool_call_id),
        text: contentText(message.content),
        isError: false,
        location: { kind: 'chat-message', messageIndex },
        entryIndex: messageIndex,
      });
    }
  });
  return { calls, results };
}

function chatToolCall(
  rawCall: Record<string, unknown>,
  entryIndex: number,
): UnifiedToolCall | null {
  const fn = isRecord(rawCall.function) ? rawCall.function : {};
  const name = stringField(fn.name);
  if (!name) return null;
  const argumentsText = typeof fn.arguments === 'string' ? fn.arguments : jsonText(fn.arguments);
  return {
    protocol: 'chat-completions',
    name,
    argumentsValue: parseJsonValue(argumentsText),
    argumentsText,
    callId: stringField(rawCall.id),
    entryIndex,
  };
}

/* ---------------- responses ---------------- */

function extractResponses(body: Record<string, unknown>): Omit<ToolExchange, 'protocol'> {
  const calls: UnifiedToolCall[] = [];
  const results: UnifiedToolResult[] = [];
  const items = Array.isArray(body.input) ? body.input.filter(isRecord) : [];
  items.forEach((item, itemIndex) => {
    if (item.type === 'function_call') {
      const name = stringField(item.name);
      if (name) {
        const argumentsText =
          typeof item.arguments === 'string' ? item.arguments : jsonText(item.arguments);
        calls.push({
          protocol: 'responses',
          name,
          argumentsValue: parseJsonValue(argumentsText),
          argumentsText,
          callId: stringField(item.call_id),
          entryIndex: itemIndex,
        });
      }
      return;
    }
    if (item.type === 'function_call_output') {
      results.push({
        protocol: 'responses',
        name: null,
        callId: stringField(item.call_id),
        text: contentText(item.output),
        isError: false,
        location: { kind: 'responses-item', itemIndex },
        entryIndex: itemIndex,
      });
      return;
    }
    // Responses input can also embed assistant message items with OpenAI tool_calls.
    if (item.role === 'assistant' && Array.isArray(item.tool_calls)) {
      for (const rawCall of item.tool_calls.filter(isRecord)) {
        const call = chatToolCall(rawCall, itemIndex);
        if (call) calls.push({ ...call, protocol: 'responses' });
      }
    }
  });
  return { calls, results };
}

/* ---------------- messages (Anthropic) ---------------- */

function extractMessages(body: Record<string, unknown>): Omit<ToolExchange, 'protocol'> {
  const calls: UnifiedToolCall[] = [];
  const results: UnifiedToolResult[] = [];
  const messages = Array.isArray(body.messages) ? body.messages.filter(isRecord) : [];
  messages.forEach((message, messageIndex) => {
    const blocks = Array.isArray(message.content) ? message.content.filter(isRecord) : null;
    if (!blocks) return;
    blocks.forEach((block, blockIndex) => {
      if (block.type === 'tool_use') {
        const name = stringField(block.name);
        if (name) {
          const argumentsText = jsonText(block.input ?? {});
          calls.push({
            protocol: 'messages',
            name,
            argumentsValue: block.input ?? parseJsonValue(argumentsText),
            argumentsText,
            callId: stringField(block.id),
            entryIndex: messageIndex,
          });
        }
        return;
      }
      if (block.type === 'tool_result') {
        results.push({
          protocol: 'messages',
          name: null,
          callId: stringField(block.tool_use_id),
          text: contentText(block.content),
          isError: block.is_error === true,
          location: { kind: 'messages-block', messageIndex, blockIndex },
          entryIndex: messageIndex,
        });
      }
    });
  });
  return { calls, results };
}

/**
 * Replace every tool-result payload field in `body` with `mask`, returning the
 * saved original values keyed by location. Pair with
 * {@link restoreToolResultContents} to scan a body while pretending tool results
 * are empty, then put their content back in the rewritten output.
 *
 * The ENTIRE content-bearing field is masked (string or content-part array),
 * so non-text parts cannot leak around the exclusion either.
 */
export function maskToolResultContents(
  body: Record<string, unknown>,
  mask: unknown = '',
): { location: ToolResultLocation; original: unknown }[] {
  const exchange = extractToolExchange(body);
  const saved: { location: ToolResultLocation; original: unknown }[] = [];
  for (const result of exchange.results) {
    const node = navigateToResultContainer(body, result.location);
    if (!node) continue;
    const original = node.get();
    node.set(mask);
    saved.push({ location: result.location, original });
  }
  return saved;
}

export function restoreToolResultContents(
  body: Record<string, unknown>,
  saved: readonly { location: ToolResultLocation; original: unknown }[],
): void {
  for (const entry of saved) {
    const node = navigateToResultContainer(body, entry.location);
    node?.set(entry.original);
  }
}

interface ResultContainerNode {
  get: () => unknown;
  set: (value: unknown) => void;
}

function navigateToResultContainer(
  body: Record<string, unknown>,
  location: ToolResultLocation,
): ResultContainerNode | null {
  if (location.kind === 'chat-message') {
    const message = asRecordArray(body.messages)[location.messageIndex];
    if (!message) return null;
    return {
      get: () => message.content,
      set: (value) => {
        message.content = value;
      },
    };
  }
  if (location.kind === 'responses-item') {
    const items = asRecordArray(body.input);
    const item = items[location.itemIndex];
    if (!item) return null;
    return {
      get: () => item.output,
      set: (value) => {
        item.output = value;
      },
    };
  }
  const message = asRecordArray(body.messages)[location.messageIndex];
  const blocks = message && Array.isArray(message.content) ? message.content.filter(isRecord) : [];
  const block = blocks[location.blockIndex];
  if (!block) return null;
  return {
    get: () => block.content,
    set: (value) => {
      block.content = value;
    },
  };
}

function asRecordArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

/* ---------------- shared decoding ---------------- */

/**
 * Decode a provider content field into plain text. Strings pass through;
 * content-part arrays contribute every text-bearing part in order; other
 * JSON values are serialized. Empty input is an empty string, never 'null'.
 */
export function contentText(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .filter(isRecord)
      .map((part) => (typeof part.text === 'string' ? part.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  return jsonText(value);
}

function stringField(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function jsonText(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

function parseJsonValue(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return trimmed;
  }
}
