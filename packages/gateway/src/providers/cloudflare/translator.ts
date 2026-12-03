import { createGatewayChatCompletionId } from '../../openai-api/object-ids.js';
import type { GatewayAttempt } from '../../attempt/types.js';
import type { GatewayProviderTranslator } from '../types.js';
import {
  gatewayEndpointForPath,
  isChatCompletions,
  isEmbeddings,
  isResponses,
} from '../endpoints.js';
import {
  arrayValue,
  booleanValue,
  compactObject,
  numberValue,
  parseObject,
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
import { sseData, sseTransform } from '../../http/streams.js';

export const cloudflareTranslator: GatewayProviderTranslator = {
  path(input) {
    const model = cloudflareModelPath(
      input.attempt.upstreamModel ?? stringValue((input.body ?? parseObject(input.bodyText)).model),
    );
    const basePath = upstreamBasePath(input.attempt);
    if (basePath.endsWith('/ai/run')) return `/${model}`;
    if (/\/accounts\/[^/]+$/i.test(basePath)) return `/ai/run/${model}`;
    return input.attempt.path;
  },
  body(input) {
    const replaced = replaceModel(input.bodyText, input.attempt.upstreamModel, input.body);
    if (isEmbeddings(input.attempt.path)) {
      return JSON.stringify(openAIEmbeddingsToCloudflare(replaced));
    }
    if (isImageGenerations(input.attempt.path)) {
      return JSON.stringify(openAIImageGenerationToCloudflare(replaced));
    }
    if (isResponses(input.attempt.path)) {
      return JSON.stringify(openAIResponsesToCloudflare(replaced, input.attempt.upstreamModel));
    }
    if (!isChatCompletions(input.attempt.path)) return replaced;
    return JSON.stringify(openAIChatToCloudflare(replaced));
  },
  async mapResponse(response, attempt) {
    if (!response.ok) return response;
    if (isEmbeddings(attempt.path)) {
      const text = await response.text();
      return new Response(mapCloudflareEmbeddingsToOpenAI(text, attempt.upstreamModel), {
        status: response.status,
        statusText: response.statusText,
        headers: headersForTranslatedBody(response.headers),
      });
    }
    if (isImageGenerations(attempt.path)) {
      const text = await response.text();
      return new Response(mapCloudflareImageGenerationToOpenAI(text), {
        status: response.status,
        statusText: response.statusText,
        headers: headersForTranslatedBody(response.headers),
      });
    }
    if (!isCloudflareChatCompatible(attempt.path)) return response;
    if (isEventStream(response.headers)) {
      const mapped = mapCloudflareStreamToOpenAI(response, attempt);
      return isResponses(attempt.path)
        ? mapChatCompletionStreamToResponses(mapped, attempt.upstreamModel)
        : mapped;
    }

    const text = await response.text();
    const bodyText = isResponses(attempt.path)
      ? chatCompletionToResponsesBody(
          mapCloudflareChatToOpenAI(text, attempt.upstreamModel),
          attempt.upstreamModel,
        )
      : mapCloudflareChatToOpenAI(text, attempt.upstreamModel);
    return new Response(bodyText, {
      status: response.status,
      statusText: response.statusText,
      headers: headersForTranslatedBody(response.headers),
    });
  },
  responseShape(attempt) {
    return isCloudflareTranslated(attempt.path) ? 'openai' : attempt.provider;
  },
};

function isCloudflareTranslated(path: string): boolean {
  return isCloudflareChatCompatible(path) || isEmbeddings(path) || isImageGenerations(path);
}

function isCloudflareChatCompatible(path: string): boolean {
  return isChatCompletions(path) || isResponses(path);
}

function isImageGenerations(path: string): boolean {
  return gatewayEndpointForPath(path) === 'image-generations';
}

function openAIResponsesToCloudflare(
  bodyText: string,
  model: string | null,
): Record<string, unknown> {
  return openAIChatToCloudflare(JSON.stringify(openAIResponsesToChatCompletion(bodyText, model)));
}

function openAIChatToCloudflare(bodyText: string): Record<string, unknown> {
  const parsed = parseObject(bodyText);
  const messages = Array.isArray(parsed.messages) ? parsed.messages.map(cloudflareMessage) : [];
  return compactObject({
    messages,
    stream: booleanValue(parsed.stream),
    tools: parsed.tools,
    tool_choice: parsed.tool_choice,
    response_format: parsed.response_format,
    temperature: numberValue(parsed.temperature),
    top_p: numberValue(parsed.top_p),
    raw: booleanValue(parsed.raw),
    max_tokens: numberValue(parsed.max_tokens) ?? numberValue(parsed.max_completion_tokens),
  });
}

function openAIEmbeddingsToCloudflare(bodyText: string): Record<string, unknown> {
  const parsed = parseObject(bodyText);
  const inputs = arrayValue(parsed.input).length > 0 ? arrayValue(parsed.input) : [parsed.input];
  return {
    text: inputs.map((input) => (typeof input === 'string' ? input : JSON.stringify(input ?? ''))),
  };
}

function openAIImageGenerationToCloudflare(bodyText: string): Record<string, unknown> {
  const parsed = parseObject(bodyText);
  const size = imageSize(stringValue(parsed.size));
  return compactObject({
    prompt: stringValue(parsed.prompt) ?? '',
    negative_prompt: stringValue(parsed.negative_prompt),
    num_steps: numberValue(parsed.num_steps) ?? numberValue(parsed.steps),
    height: size?.height,
    width: size?.width,
    seed: numberValue(parsed.seed),
  });
}

function mapCloudflareChatToOpenAI(bodyText: string, fallbackModel: string | null): string {
  const body = parseObject(bodyText);
  if (!Object.keys(body).length) return bodyText;
  const result = parseObject(body.result);
  return JSON.stringify({
    id: createGatewayChatCompletionId(),
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: fallbackModel,
    ...(result.usage ? { usage: result.usage } : {}),
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: cloudflareTextResult(result),
          ...(result.tool_calls ? { tool_calls: result.tool_calls } : {}),
          ...(result.reasoning_content ? { reasoning_content: result.reasoning_content } : {}),
        },
        finish_reason: result.tool_calls ? 'tool_calls' : 'stop',
      },
    ],
  });
}

function mapCloudflareEmbeddingsToOpenAI(bodyText: string, fallbackModel: string | null): string {
  const body = parseObject(bodyText);
  if (!Object.keys(body).length) return bodyText;
  const result = parseObject(body.result);
  const embeddings = Array.isArray(result.data) ? result.data : [];
  return JSON.stringify({
    object: 'list',
    model: fallbackModel,
    data: embeddings.map((embedding, index) => ({
      object: 'embedding',
      index,
      embedding: Array.isArray(embedding) ? embedding : [],
    })),
    usage: { prompt_tokens: 0, total_tokens: 0 },
  });
}

function mapCloudflareImageGenerationToOpenAI(bodyText: string): string {
  const body = parseObject(bodyText);
  if (!Object.keys(body).length) return bodyText;
  const result = parseObject(body.result);
  return JSON.stringify({
    created: Math.floor(Date.now() / 1000),
    data: stringValue(result.image) ? [{ b64_json: stringValue(result.image) }] : [],
  });
}

interface CloudflareStreamState {
  id: string;
  model: string | null;
  created: number;
  done: boolean;
  sentRole: boolean;
}

function mapCloudflareStreamToOpenAI(response: Response, attempt: GatewayAttempt): Response {
  if (!response.body) return response;
  const state: CloudflareStreamState = {
    id: createGatewayChatCompletionId(),
    model: attempt.upstreamModel,
    created: Math.floor(Date.now() / 1000),
    done: false,
    sentRole: false,
  };
  const stream = response.body.pipeThrough(
    sseTransform(
      (block) => {
        const data = sseData(block);
        if (!data) return [];
        if (data === '[DONE]') {
          state.done = true;
          return ['data: [DONE]\n\n'];
        }
        const event = parseObject(data);
        const content = cloudflareTextResult(event);
        const usage = event.usage
          ? [`data: ${JSON.stringify({ choices: [], usage: event.usage })}\n\n`]
          : [];
        if (!content && !event.tool_calls && !event.reasoning_content) return usage;
        const delta = compactObject({
          role: state.sentRole ? undefined : 'assistant',
          content: content || undefined,
          tool_calls: event.tool_calls,
          reasoning_content: event.reasoning_content,
        });
        state.sentRole = true;
        return [openAIStreamChunk(state, delta), ...usage];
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

function cloudflareMessage(message: unknown): Record<string, unknown> {
  const record = parseObject(message);
  return {
    ...record,
    role: record.role === 'developer' ? 'system' : record.role,
  };
}

function cloudflareTextResult(record: Record<string, unknown>): string {
  return stringValue(record.response) ?? stringValue(record.response_text) ?? '';
}

function imageSize(value: string | undefined): { width: number; height: number } | undefined {
  if (!value) return undefined;
  const match = /^(\d+)x(\d+)$/i.exec(value.trim());
  if (!match) return undefined;
  return { width: Number(match[1]), height: Number(match[2]) };
}

function upstreamBasePath(attempt: GatewayAttempt): string {
  const baseUrl = attempt.upstream.baseUrl;
  if (!baseUrl) return '/client/v4/accounts/account_id/ai/run';
  try {
    return new URL(baseUrl).pathname.replace(/\/+$/, '').toLowerCase();
  } catch {
    return '';
  }
}

function cloudflareModelPath(value: string | undefined | null): string {
  const model = value?.trim().replace(/^\/+/, '') || '@cf/meta/llama-3.1-8b-instruct';
  return model.split('/').map(encodeURIComponent).join('/');
}
