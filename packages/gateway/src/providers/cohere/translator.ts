import { createGatewayChatCompletionId } from '../../openai-api/object-ids.js';
import type { GatewayAttempt } from '../../attempt/types.js';
import type { GatewayProviderTranslator } from '../types.js';
import { isChatCompletions, isEmbeddings, isRerank, isResponses } from '../endpoints.js';
import {
  arrayValue,
  booleanValue,
  compactObject,
  numberValue,
  parseObject,
  stringArray,
  stringValue,
} from '../../http/json.js';
import {
  chatCompletionToResponsesBody,
  openAIResponsesToChatCompletion,
} from '../../openai-api/responses.js';
import { openAIStreamChunk } from '../../openai-api/chat-completions.js';
import { replaceModel } from '../../openai-api/request-body.js';
import { headersForTranslatedBody } from '../../http/headers.js';
import { isEventStream } from '../../http/streams.js';
import { mapChatCompletionStreamToResponses } from '../../openai-api/responses-bridge.js';
import { lineTransform } from '../../http/streams.js';
import { openAIMessageContentText } from '../../openai-api/message-content.js';

function findLastIndex<T>(values: T[], predicate: (value: T) => boolean): number {
  for (let index = values.length - 1; index >= 0; index -= 1) {
    if (predicate(values[index]!)) return index;
  }
  return -1;
}

export const cohereTranslator: GatewayProviderTranslator = {
  path(input) {
    if (isEmbeddings(input.attempt.path)) return '/v2/embed';
    if (isRerank(input.attempt.path)) return '/v1/rerank';
    return isCohereChatCompatible(input.attempt.path) ? '/v1/chat' : input.attempt.path;
  },
  body(input) {
    const replaced = replaceModel(input.bodyText, input.attempt.upstreamModel, input.body);
    if (isEmbeddings(input.attempt.path)) {
      return JSON.stringify(openAIEmbeddingsToCohere(replaced, input.attempt.upstreamModel));
    }
    if (isRerank(input.attempt.path)) {
      return JSON.stringify(rerankToCohere(replaced, input.attempt.upstreamModel));
    }
    if (isResponses(input.attempt.path)) {
      return JSON.stringify(openAIResponsesToCohere(replaced, input.attempt.upstreamModel));
    }
    if (!isChatCompletions(input.attempt.path)) return replaced;
    return JSON.stringify(openAIChatToCohere(replaced, input.attempt.upstreamModel));
  },
  async mapResponse(response, attempt) {
    if (isEmbeddings(attempt.path) && response.ok) {
      const text = await response.text();
      return new Response(mapCohereEmbeddingsToOpenAI(text, attempt.upstreamModel), {
        status: response.status,
        statusText: response.statusText,
        headers: headersForTranslatedBody(response.headers),
      });
    }
    if (isRerank(attempt.path) && response.ok) {
      const text = await response.text();
      return new Response(text, {
        status: response.status,
        statusText: response.statusText,
        headers: headersForTranslatedBody(response.headers),
      });
    }
    if (!isCohereChatCompatible(attempt.path) || !response.ok) return response;
    if (isEventStream(response.headers)) {
      const mapped = mapCohereStreamToOpenAI(response, attempt);
      return isResponses(attempt.path)
        ? mapChatCompletionStreamToResponses(mapped, attempt.upstreamModel)
        : mapped;
    }

    const text = await response.text();
    const bodyText = isResponses(attempt.path)
      ? chatCompletionToResponsesBody(
          mapCohereChatToOpenAI(text, attempt.upstreamModel),
          attempt.upstreamModel,
        )
      : mapCohereChatToOpenAI(text, attempt.upstreamModel);
    return new Response(bodyText, {
      status: response.status,
      statusText: response.statusText,
      headers: headersForTranslatedBody(response.headers),
    });
  },
  responseShape(attempt) {
    if (isEmbeddings(attempt.path)) return 'openai';
    return isCohereChatCompatible(attempt.path) ? 'openai' : attempt.provider;
  },
};

function isCohereChatCompatible(path: string): boolean {
  return isChatCompletions(path) || isResponses(path);
}

function openAIResponsesToCohere(bodyText: string, model: string | null): Record<string, unknown> {
  return openAIChatToCohere(
    JSON.stringify(openAIResponsesToChatCompletion(bodyText, model)),
    model,
  );
}

function openAIChatToCohere(bodyText: string, model: string | null): Record<string, unknown> {
  const parsed = parseObject(bodyText);
  const messages = Array.isArray(parsed.messages) ? parsed.messages.map(parseObject) : [];
  const lastUserIndex = findLastIndex(messages, (message) => message.role === 'user');
  const lastUser = lastUserIndex >= 0 ? messages[lastUserIndex] : messages[messages.length - 1];
  const modelName = model ?? stringValue(parsed.model) ?? 'command-r';
  const cohereModel = modelName.endsWith('-internet')
    ? modelName.slice(0, -'-internet'.length)
    : modelName;

  return compactObject({
    model: cohereModel,
    message: openAIMessageContentText(lastUser?.content),
    chat_history: messages
      .filter((_, index) => index !== lastUserIndex)
      .map(cohereChatHistoryMessage)
      .filter((message): message is Record<string, unknown> => Boolean(message)),
    connectors: modelName.endsWith('-internet') ? [{ id: 'web-search' }] : undefined,
    stream: booleanValue(parsed.stream),
    temperature: numberValue(parsed.temperature),
    max_tokens: numberValue(parsed.max_tokens) ?? numberValue(parsed.max_completion_tokens),
    p: numberValue(parsed.top_p),
    k: numberValue(parsed.top_k),
    stop_sequences: stringArray(parsed.stop),
    frequency_penalty: numberValue(parsed.frequency_penalty),
    presence_penalty: numberValue(parsed.presence_penalty),
    seed: numberValue(parsed.seed),
  });
}

function openAIEmbeddingsToCohere(bodyText: string, model: string | null): Record<string, unknown> {
  const parsed = parseObject(bodyText);
  const inputs = arrayValue(parsed.input).length > 0 ? arrayValue(parsed.input) : [parsed.input];
  return compactObject({
    model: model ?? stringValue(parsed.model),
    texts: inputs.map((input) => (typeof input === 'string' ? input : JSON.stringify(input ?? ''))),
    input_type: stringValue(parsed.input_type) ?? 'search_document',
    embedding_types: cohereEmbeddingTypes(parsed.encoding_format),
    output_dimension: numberValue(parsed.dimensions),
  });
}

function rerankToCohere(bodyText: string, model: string | null): Record<string, unknown> {
  const parsed = parseObject(bodyText);
  return compactObject({
    model: model ?? stringValue(parsed.model),
    query: parsed.query,
    documents: parsed.documents,
    top_n: numberValue(parsed.top_n),
    rank_fields: Array.isArray(parsed.rank_fields) ? parsed.rank_fields : undefined,
    return_documents: booleanValue(parsed.return_documents),
    max_chunks_per_doc: numberValue(parsed.max_chunks_per_doc),
    max_tokens_per_doc: numberValue(parsed.max_tokens_per_doc),
  });
}

function mapCohereChatToOpenAI(bodyText: string, fallbackModel: string | null): string {
  const body = parseObject(bodyText);
  if (!Object.keys(body).length) return bodyText;
  return JSON.stringify({
    id: stringValue(body.response_id) ?? createGatewayChatCompletionId(),
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: fallbackModel,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: stringValue(body.text) ?? '' },
        finish_reason: cohereFinishReason(stringValue(body.finish_reason)),
      },
    ],
    usage: cohereUsageToOpenAI(parseObject(body.meta)),
  });
}

function mapCohereEmbeddingsToOpenAI(bodyText: string, fallbackModel: string | null): string {
  const body = parseObject(bodyText);
  if (!Object.keys(body).length) return bodyText;
  const embeddings = cohereEmbeddingVectors(body.embeddings);
  return JSON.stringify({
    object: 'list',
    model: fallbackModel,
    data: embeddings.map((embedding, index) => ({
      object: 'embedding',
      index,
      embedding,
    })),
    usage: cohereEmbeddingUsage(parseObject(body.meta)),
  });
}

function mapCohereStreamToOpenAI(response: Response, attempt: GatewayAttempt): Response {
  if (!response.body) return response;
  const state = {
    id: createGatewayChatCompletionId(),
    model: attempt.upstreamModel,
    created: Math.floor(Date.now() / 1000),
    done: false,
  };
  const stream = response.body.pipeThrough(
    lineTransform(
      (line) => {
        const event = parseObject(line.startsWith('data:') ? line.slice(5).trim() : line);
        const type = stringValue(event.event_type);
        if (type === 'text-generation') {
          return [
            openAIStreamChunk(state, { role: 'assistant', content: stringValue(event.text) ?? '' }),
          ];
        }
        if (type === 'stream-end') {
          const responseBody = parseObject(event.response);
          const usage = cohereUsageToOpenAI(parseObject(responseBody.meta));
          state.done = true;
          return [
            openAIStreamChunk(
              state,
              {},
              {
                finish_reason: cohereFinishReason(stringValue(responseBody.finish_reason)),
                usage,
              },
            ),
            'data: [DONE]\n\n',
          ];
        }
        return [];
      },
      () => (state.done ? [] : ['data: [DONE]\n\n']),
    ),
  );
  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers: headersForTranslatedBody(response.headers),
  });
}

function cohereChatHistoryMessage(
  message: Record<string, unknown>,
): Record<string, unknown> | null {
  const role = stringValue(message.role);
  const text = openAIMessageContentText(message.content);
  if (!role || !text) return null;
  return {
    role:
      role === 'assistant'
        ? 'CHATBOT'
        : role === 'system'
          ? 'SYSTEM'
          : role === 'tool'
            ? 'TOOL'
            : 'USER',
    message: text,
  };
}

function cohereUsageToOpenAI(meta: Record<string, unknown>): Record<string, unknown> {
  const tokens = parseObject(meta.tokens);
  const billedUnits = parseObject(meta.billed_units);
  const promptTokens = numberValue(tokens.input_tokens) ?? numberValue(billedUnits.input_tokens);
  const completionTokens =
    numberValue(tokens.output_tokens) ?? numberValue(billedUnits.output_tokens);
  return compactObject({
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens:
      promptTokens !== undefined && completionTokens !== undefined
        ? promptTokens + completionTokens
        : undefined,
  });
}

function cohereEmbeddingUsage(meta: Record<string, unknown>): Record<string, unknown> {
  const tokens = parseObject(meta.tokens);
  const billedUnits = parseObject(meta.billed_units);
  const promptTokens = numberValue(tokens.input_tokens) ?? numberValue(billedUnits.input_tokens);
  return compactObject({
    prompt_tokens: promptTokens,
    total_tokens: promptTokens,
  });
}

function cohereFinishReason(value: string | undefined): string | null {
  if (!value) return null;
  if (value === 'COMPLETE') return 'stop';
  if (value === 'MAX_TOKENS') return 'length';
  return value.toLowerCase();
}

function cohereEmbeddingTypes(value: unknown): string[] | undefined {
  if (typeof value === 'string') return [value];
  if (!Array.isArray(value)) return undefined;
  const values = value.filter((item): item is string => typeof item === 'string');
  return values.length > 0 ? values : undefined;
}

function cohereEmbeddingVectors(value: unknown): unknown[][] {
  if (Array.isArray(value)) return value.map(arrayValue);
  const record = parseObject(value);
  const firstVectorList = Object.values(record).find(
    (candidate) => Array.isArray(candidate) && Array.isArray(candidate[0]),
  );
  return Array.isArray(firstVectorList) ? firstVectorList.map(arrayValue) : [];
}
