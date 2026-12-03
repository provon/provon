import { toJsonValue as normalizeJsonValue, type JsonValue } from '@provon/telemetry-schema';
import type { GatewayRequestGenAI, GatewayResponseGenAI } from '../telemetry/types.js';
import type { GatewayUsage } from '../usage/types.js';
import { classifyProviderError } from '../attempt/error-classification.js';
import { parseJsonRecord as parseJsonObject, recordValue as asRecord } from '../http/json.js';
import { sseData } from '../http/streams.js';

type JsonObject = { [key: string]: JsonValue };

interface OpenAIStreamChoiceState {
  role?: string | null;
  content?: string | null;
  reasoningContent?: string | null;
  finishReason?: string | null;
  toolCalls: Map<number, OpenAIStreamToolCallState>;
}

interface OpenAIStreamToolCallState {
  id?: string | null;
  type?: string | null;
  name?: string | null;
  arguments?: string | null;
}

export interface GatewayBodyMetadata {
  requestModel?: string | null;
  responseModel?: string | null;
  responseId?: string | null;
  finishReasons?: string[] | null;
  usage?: GatewayUsage;
  requestGenAI?: GatewayRequestGenAI;
  responseGenAI?: GatewayResponseGenAI;
  stream: boolean;
}

export function extractRequestMetadata(bodyText: string): GatewayBodyMetadata {
  return extractRequestMetadataFromBody(parseJsonObject(bodyText));
}

export function extractRequestMetadataFromBody(
  body: Record<string, unknown> | null,
): GatewayBodyMetadata {
  return {
    requestModel: stringValue(body?.['model']),
    requestGenAI: openAIRequestGenAI(body),
    stream: booleanValue(body?.['stream']) ?? false,
  };
}

export function extractResponseMetadata(
  provider: string,
  bodyText: string,
  fallbackRequestModel?: string | null,
): GatewayBodyMetadata {
  const normalizedProvider = provider.toLowerCase();
  if (looksLikeEventStream(bodyText)) {
    return extractStreamResponseMetadata(normalizedProvider, bodyText, fallbackRequestModel);
  }
  const body = parseJsonObject(bodyText);
  if (!body) {
    return {
      responseModel: fallbackRequestModel ?? null,
      stream: false,
    };
  }

  if (normalizedProvider === 'anthropic') {
    return {
      responseModel: stringValue(body['model']) ?? fallbackRequestModel ?? null,
      responseId: stringValue(body['id']),
      finishReasons: stringValue(body['stop_reason']) ? [stringValue(body['stop_reason'])!] : null,
      usage: anthropicUsage(asRecord(body['usage'])),
      stream: false,
    };
  }

  return {
    responseModel: stringValue(body['model']) ?? fallbackRequestModel ?? null,
    responseId: stringValue(body['id']),
    finishReasons: openAIFinishReasons(body),
    usage: openAIUsage(asRecord(body['usage'])),
    responseGenAI: openAIResponseGenAI(body),
    stream: false,
  };
}

export function extractProviderErrorType(
  provider: string,
  status: number,
  bodyText: string,
): string | null {
  if (status < 400) return null;
  const classification = classifyProviderError({ provider, status, bodyText });
  if (classification) return classification.code;
  const body = parseJsonObject(bodyText);
  const error = asRecord(body?.['error']);
  return (
    stringValue(error?.['type']) ??
    stringValue(error?.['code']) ??
    stringValue(error?.['message']) ??
    `${provider}.http_${status}`
  );
}

function extractStreamResponseMetadata(
  provider: string,
  bodyText: string,
  fallbackRequestModel?: string | null,
): GatewayBodyMetadata {
  let responseModel: string | null = fallbackRequestModel ?? null;
  let responseId: string | null = null;
  let finishReasons: string[] | null = null;
  let usage: GatewayUsage | undefined;
  const responseGenAI = provider === 'anthropic' ? undefined : openAIStreamResponseGenAI(bodyText);

  for (const event of parseSseDataEvents(bodyText)) {
    if (event === '[DONE]') continue;
    const chunk = parseJsonObject(event);
    if (!chunk) continue;
    const responsesSnapshot = asRecord(chunk['response']);
    responseModel =
      stringValue(responsesSnapshot?.['model']) ?? stringValue(chunk['model']) ?? responseModel;
    responseId = stringValue(responsesSnapshot?.['id']) ?? stringValue(chunk['id']) ?? responseId;
    if (provider === 'anthropic') {
      const message = asRecord(chunk['message']);
      responseModel = stringValue(message?.['model']) ?? responseModel;
      responseId = stringValue(message?.['id']) ?? responseId;
      const delta = asRecord(chunk['delta']);
      const stopReason = stringValue(delta?.['stop_reason']);
      if (stopReason) finishReasons = [...(finishReasons ?? []), stopReason];
      usage = mergeUsage(usage, anthropicUsage(asRecord(message?.['usage'])));
      usage = mergeUsage(usage, anthropicUsage(asRecord(chunk['usage'])));
      continue;
    }
    const metadataBody = responsesSnapshot ?? chunk;
    const reasons = openAIFinishReasons(metadataBody);
    if (reasons) {
      finishReasons = responsesSnapshot ? reasons : [...(finishReasons ?? []), ...reasons];
    }
    usage = mergeUsage(usage, openAIUsage(asRecord(metadataBody['usage'])));
  }

  return {
    responseModel,
    responseId,
    finishReasons,
    usage,
    responseGenAI,
    stream: true,
  };
}

function openAIUsage(usage: Record<string, unknown> | null): GatewayUsage | undefined {
  if (!usage) return undefined;
  const promptDetails = asRecord(usage['prompt_tokens_details']);
  const completionDetails = asRecord(usage['completion_tokens_details']);
  return pruneUsage({
    inputTokens: numberValue(usage['prompt_tokens']) ?? numberValue(usage['input_tokens']),
    outputTokens: numberValue(usage['completion_tokens']) ?? numberValue(usage['output_tokens']),
    reasoningOutputTokens: numberValue(completionDetails?.['reasoning_tokens']),
    cacheCreationInputTokens: numberValue(usage['cache_creation_input_tokens']),
    cacheReadInputTokens:
      numberValue(promptDetails?.['cached_tokens']) ??
      numberValue(usage['prompt_cache_hit_tokens']) ??
      numberValue(usage['cache_read_input_tokens']),
  });
}

function openAIRequestGenAI(body: Record<string, unknown> | null): GatewayRequestGenAI | undefined {
  if (!body) return undefined;
  const genAI = pruneObject({
    choiceCount: integerValue(body['n']),
    seed: integerValue(body['seed']),
    frequencyPenalty: numberValue(body['frequency_penalty']),
    maxTokens:
      integerValue(body['max_tokens']) ??
      integerValue(body['max_completion_tokens']) ??
      integerValue(body['max_output_tokens']),
    presencePenalty: numberValue(body['presence_penalty']),
    stopSequences: stringListValue(body['stop']),
    temperature: numberValue(body['temperature']),
    topK: numberValue(body['top_k']),
    topP: numberValue(body['top_p']),
    encodingFormats: stringListValue(body['encoding_format']),
    inputMessages: openAIInputMessages(body) ?? openAIResponsesInputMessages(body),
    systemInstructions: openAISystemInstructions(body) ?? openAIResponsesInstructions(body),
    toolDefinitions: jsonArrayValue(body['tools']),
  });
  return Object.keys(genAI).length > 0 ? genAI : undefined;
}

function openAIResponseGenAI(
  body: Record<string, unknown> | null,
): GatewayResponseGenAI | undefined {
  if (!body) return undefined;
  const outputMessages = openAIOutputMessages(body) ?? openAIResponsesOutputMessages(body);
  return outputMessages ? { outputMessages } : undefined;
}

function openAIStreamResponseGenAI(bodyText: string): GatewayResponseGenAI | undefined {
  const states = new Map<number, OpenAIStreamChoiceState>();
  const responsesItems = new Map<number, JsonValue>();
  let responsesSnapshotMessages: JsonValue | null = null;
  for (const event of parseSseDataEvents(bodyText)) {
    if (event === '[DONE]') continue;
    const chunk = parseJsonObject(event);
    if (!chunk) continue;

    const responsesSnapshot = asRecord(chunk['response']);
    const snapshotMessages = responsesSnapshot
      ? openAIResponsesOutputMessages(responsesSnapshot)
      : null;
    if (snapshotMessages) responsesSnapshotMessages = snapshotMessages;

    const responseItem = normalizeJsonValue(chunk['item']);
    const outputIndex = integerValue(chunk['output_index']);
    if (responseItem !== null && responseItem !== undefined && outputIndex !== null) {
      responsesItems.set(outputIndex, responseItem);
    }

    const choices = Array.isArray(chunk['choices']) ? chunk['choices'] : [];
    for (const choice of choices) {
      const record = asRecord(choice);
      if (!record) continue;
      const index = integerValue(record['index']) ?? 0;
      const state: OpenAIStreamChoiceState = states.get(index) ?? {
        toolCalls: new Map<number, OpenAIStreamToolCallState>(),
      };
      const delta = asRecord(record['delta']);
      if (delta) {
        state.role = stringValue(delta['role']) ?? state.role;
        state.content = appendText(state.content, stringValue(delta['content']));
        state.reasoningContent = appendText(
          state.reasoningContent,
          stringValue(delta['reasoning_content']),
        );
        mergeStreamToolCalls(state.toolCalls, delta['tool_calls']);
      }
      state.finishReason = stringValue(record['finish_reason']) ?? state.finishReason;
      states.set(index, state);
    }
  }
  if (responsesSnapshotMessages) return { outputMessages: responsesSnapshotMessages };

  const responsesOutputMessages = openAIResponsesOutputMessages({
    output: [...responsesItems.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, item]) => item),
  });
  if (responsesOutputMessages) return { outputMessages: responsesOutputMessages };

  const outputMessages = [...states.values()]
    .map(openAIStreamMessage)
    .filter((message): message is JsonObject => Boolean(message));
  return outputMessages.length > 0 ? { outputMessages } : undefined;
}

function openAIInputMessages(body: Record<string, unknown>): JsonValue | null {
  const messages = Array.isArray(body['messages']) ? body['messages'] : null;
  if (!messages) return null;
  const normalized = messages
    .map(openAIMessage)
    .filter((message): message is JsonValue => Boolean(message));
  return normalized.length > 0 ? normalized : null;
}

function openAIResponsesInputMessages(body: Record<string, unknown>): JsonValue | null {
  const input = body['input'];
  if (typeof input === 'string' && input.length > 0) {
    return [{ role: 'user', parts: [{ type: 'text', content: input }] }];
  }
  if (!Array.isArray(input)) return null;
  const messages = input
    .map((item) => {
      if (typeof item === 'string') {
        return { role: 'user', parts: [{ type: 'text', content: item }] };
      }
      const record = asRecord(item);
      if (!record) return null;
      const type = stringValue(record['type']);
      if (type === 'function_call_output') {
        return pruneObject<JsonObject>({
          role: 'tool',
          tool_call_id: stringValue(record['call_id']),
          parts: partsForContent(record['output']),
        });
      }
      const role = stringValue(record['role']) ?? (type === 'message' ? 'user' : null);
      if (!role) return null;
      return pruneObject<JsonObject>({
        role,
        parts: partsForContent(record['content'] ?? record['text']),
      });
    })
    .filter((message): message is JsonObject => Boolean(message));
  return messages.length > 0 ? messages : null;
}

function openAIOutputMessages(body: Record<string, unknown>): JsonValue | null {
  const choices = Array.isArray(body['choices']) ? body['choices'] : [];
  const messages = choices
    .map((choice) => {
      const record = asRecord(choice);
      const message = openAIMessage(record?.['message']);
      if (!message || typeof message !== 'object' || Array.isArray(message)) return null;
      const finishReason = stringValue(record?.['finish_reason']);
      return finishReason ? { ...message, finish_reason: finishReason } : message;
    })
    .filter((message): message is JsonObject => Boolean(message));
  return messages.length > 0 ? messages : null;
}

function openAIResponsesOutputMessages(body: Record<string, unknown>): JsonValue | null {
  const output = Array.isArray(body['output']) ? body['output'] : [];
  const messages = output
    .map((item) => {
      const record = asRecord(item);
      if (!record) return null;
      const type = stringValue(record['type']);
      if (type === 'function_call') {
        return pruneObject<JsonObject>({
          role: 'assistant',
          parts: [
            pruneObject<JsonObject>({
              type: 'tool_call',
              id: stringValue(record['call_id']) ?? stringValue(record['id']),
              name: stringValue(record['name']),
              arguments:
                parseMaybeJson(stringValue(record['arguments'])) ??
                stringValue(record['arguments']),
            }),
          ],
          finish_reason: stringValue(record['status']),
        });
      }
      if (type !== 'message' && record['content'] === undefined) return null;
      return pruneObject<JsonObject>({
        role: stringValue(record['role']) ?? 'assistant',
        parts: partsForContent(record['content']),
        finish_reason: stringValue(record['status']),
      });
    })
    .filter((message): message is JsonObject => Boolean(message));
  if (messages.length > 0) return messages;
  const outputText = stringValue(body['output_text']);
  return outputText
    ? [{ role: 'assistant', parts: [{ type: 'text', content: outputText }] }]
    : null;
}

function openAISystemInstructions(body: Record<string, unknown>): JsonValue | null {
  const messages = Array.isArray(body['messages']) ? body['messages'] : [];
  const instructions = messages
    .map(asRecord)
    .filter((message): message is Record<string, unknown> => message?.['role'] === 'system')
    .flatMap((message) => partsForContent(message['content']));
  return instructions.length > 0 ? instructions : null;
}

function openAIResponsesInstructions(body: Record<string, unknown>): JsonValue | null {
  const instructions = stringValue(body['instructions']);
  return instructions ? [{ type: 'text', content: instructions }] : null;
}

function openAIMessage(value: unknown): JsonValue | null {
  const record = asRecord(value);
  if (!record) return null;
  const role = stringValue(record['role']);
  const parts = [
    ...partsForContent(record['reasoning_content'], 'reasoning'),
    ...partsForContent(record['content']),
    ...partsForToolCalls(record['tool_calls']),
  ];
  const message: Record<string, JsonValue> = {};
  if (role) message['role'] = role;
  if (parts.length > 0) message['parts'] = parts;
  if (stringValue(record['name'])) message['name'] = stringValue(record['name']);
  if (stringValue(record['tool_call_id']))
    message['tool_call_id'] = stringValue(record['tool_call_id']);
  return Object.keys(message).length > 0 ? message : null;
}

function partsForContent(value: unknown, defaultType = 'text'): JsonValue[] {
  if (typeof value === 'string') {
    return value.length > 0 ? [{ type: defaultType, content: value }] : [];
  }
  if (!Array.isArray(value)) return [];
  return value
    .map((part) => {
      if (typeof part === 'string') return { type: defaultType, content: part };
      const record = asRecord(part);
      if (!record) return null;
      const type = stringValue(record['type']) ?? defaultType;
      const text = stringValue(record['text']) ?? stringValue(record['content']);
      if (text) return { type, content: text };
      const imageUrl = asRecord(record['image_url']);
      const url = stringValue(imageUrl?.['url']) ?? stringValue(record['url']);
      if (url) return { type, image_url: url };
      return jsonObjectValue(record);
    })
    .filter((part): part is JsonObject => Boolean(part));
}

function partsForToolCalls(value: unknown): JsonValue[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((toolCall) => {
      const record = asRecord(toolCall);
      if (!record) return null;
      const fn = asRecord(record['function']);
      return pruneObject<JsonObject>({
        type: 'tool_call',
        id: stringValue(record['id']),
        name: stringValue(fn?.['name']),
        arguments: parseMaybeJson(stringValue(fn?.['arguments'])) ?? stringValue(fn?.['arguments']),
      });
    })
    .filter((part): part is JsonObject => Boolean(part && Object.keys(part).length > 1));
}

function mergeStreamToolCalls(
  states: Map<number, OpenAIStreamToolCallState>,
  value: unknown,
): void {
  if (!Array.isArray(value)) return;
  for (const toolCall of value) {
    const record = asRecord(toolCall);
    if (!record) continue;
    const index = integerValue(record['index']) ?? states.size;
    const state = states.get(index) ?? {};
    const fn = asRecord(record['function']);
    state.id = stringValue(record['id']) ?? state.id;
    state.type = stringValue(record['type']) ?? state.type;
    state.name = stringValue(fn?.['name']) ?? state.name;
    state.arguments = appendText(state.arguments, stringValue(fn?.['arguments']));
    states.set(index, state);
  }
}

function openAIStreamMessage(state: OpenAIStreamChoiceState): JsonObject | null {
  const parts = [
    ...partsForContent(state.reasoningContent, 'reasoning'),
    ...partsForContent(state.content),
    ...partsForStreamToolCalls(state.toolCalls),
  ];
  const message = pruneObject<JsonObject>({
    role: state.role ?? 'assistant',
    parts,
    finish_reason: state.finishReason ?? null,
  });
  return parts.length > 0 || state.finishReason ? message : null;
}

function partsForStreamToolCalls(states: Map<number, OpenAIStreamToolCallState>): JsonValue[] {
  return [...states.values()]
    .map((state) =>
      pruneObject<JsonObject>({
        type: 'tool_call',
        id: state.id ?? null,
        name: state.name ?? null,
        arguments: parseMaybeJson(state.arguments ?? null) ?? state.arguments ?? null,
      }),
    )
    .filter((part): part is JsonObject => Object.keys(part).length > 1);
}

function anthropicUsage(usage: Record<string, unknown> | null): GatewayUsage | undefined {
  if (!usage) return undefined;
  const inputTokens = numberValue(usage['input_tokens']);
  const cacheCreationInputTokens = numberValue(usage['cache_creation_input_tokens']);
  const cacheReadInputTokens = numberValue(usage['cache_read_input_tokens']);
  return pruneUsage({
    inputTokens: sumOptionalNumbers([inputTokens, cacheCreationInputTokens, cacheReadInputTokens]),
    outputTokens: numberValue(usage['output_tokens']),
    cacheCreationInputTokens,
    cacheReadInputTokens,
  });
}

function openAIFinishReasons(body: Record<string, unknown>): string[] | null {
  const choices = Array.isArray(body['choices']) ? body['choices'] : [];
  const reasons = choices
    .map((choice) => stringValue(asRecord(choice)?.['finish_reason']))
    .filter((value): value is string => Boolean(value));
  if (reasons.length > 0) return reasons;
  const status = stringValue(body['status']);
  return status ? [status] : null;
}

/**
 * Splits a captured SSE body into its per-event `data` payloads.
 *
 * Only the block split lives here: the gateway's buffering writer already frames
 * events on `\n\n`, so this reader must split the same way, and that framing
 * differs from the streaming separator handling in `http-streams`. Extracting
 * the `data:` lines within a block is not gateway-specific, so it comes from
 * `sseData` rather than a second copy of the same logic.
 */
function parseSseDataEvents(bodyText: string): string[] {
  const events: string[] = [];
  for (const block of bodyText.split(/\n\n+/)) {
    const data = sseData(block);
    if (data) events.push(data);
  }
  return events;
}

function looksLikeEventStream(bodyText: string): boolean {
  return bodyText.includes('\ndata:') || bodyText.startsWith('data:');
}

function mergeUsage(
  current: GatewayUsage | undefined,
  next: GatewayUsage | undefined,
): GatewayUsage | undefined {
  if (!next) return current;
  return pruneUsage({
    inputTokens: next.inputTokens ?? current?.inputTokens ?? null,
    outputTokens: next.outputTokens ?? current?.outputTokens ?? null,
    reasoningOutputTokens: next.reasoningOutputTokens ?? current?.reasoningOutputTokens ?? null,
    cacheCreationInputTokens:
      next.cacheCreationInputTokens ?? current?.cacheCreationInputTokens ?? null,
    cacheReadInputTokens: next.cacheReadInputTokens ?? current?.cacheReadInputTokens ?? null,
  });
}

function pruneUsage(usage: GatewayUsage): GatewayUsage | undefined {
  const entries = Object.entries(usage).filter(
    ([, value]) => value !== undefined && value !== null,
  );
  if (entries.length === 0) return undefined;
  return Object.fromEntries(entries) as GatewayUsage;
}

function sumOptionalNumbers(values: Array<number | null | undefined>): number | undefined {
  const present = values.filter((value): value is number => value !== null && value !== undefined);
  return present.length > 0 ? present.reduce((sum, value) => sum + value, 0) : undefined;
}

function appendText(current: string | null | undefined, next: string | null): string | null {
  if (!next) return current ?? null;
  return `${current ?? ''}${next}`;
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function booleanValue(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function numberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function integerValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

function stringListValue(value: unknown): string[] | null {
  if (typeof value === 'string' && value.length > 0) return [value];
  if (!Array.isArray(value)) return null;
  const values = value.filter(
    (item): item is string => typeof item === 'string' && item.length > 0,
  );
  return values.length > 0 ? values : null;
}

function jsonArrayValue(value: unknown): JsonValue[] | null {
  if (!Array.isArray(value)) return null;
  const values = value
    .map((item) => normalizeJsonValue(item))
    .filter((item): item is JsonValue => item !== null && item !== undefined);
  return values.length > 0 ? values : null;
}

function parseMaybeJson(value: string | null): JsonValue | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (isJsonContainerString(trimmed)) {
    return normalizeJsonValue(trimmed, { rejectInvalidJsonContainer: true });
  }
  try {
    return normalizeJsonValue(JSON.parse(trimmed) as unknown);
  } catch {
    return null;
  }
}

function jsonObjectValue(value: unknown): JsonObject | null {
  const jsonValue = normalizeJsonValue(value);
  return jsonValue && typeof jsonValue === 'object' && !Array.isArray(jsonValue)
    ? (jsonValue as JsonObject)
    : null;
}

function isJsonContainerString(value: string): boolean {
  return value.startsWith('{') || value.startsWith('[');
}

function pruneObject<T extends object>(input: T): T {
  return Object.fromEntries(
    Object.entries(input).filter(
      ([, value]) =>
        value !== undefined && value !== null && (!Array.isArray(value) || value.length > 0),
    ),
  ) as T;
}
