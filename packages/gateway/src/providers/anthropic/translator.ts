import {
  createGatewayAnthropicToolUseId,
  createGatewayChatCompletionId,
  createGatewayResponsesMessageId,
  createGatewayToolCallId,
} from '../../openai-api/object-ids.js';
import type { GatewayAttempt } from '../../attempt/types.js';
import type { GatewayProviderTranslator } from '../types.js';
import { isChatCompletions, isResponses } from '../endpoints.js';
import {
  compactObject,
  numberValue,
  parseObject,
  stringValue,
  sumOptionalNumbers,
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
import { parseDataUri, parseOpenAIToolArguments } from '../../openai-api/payload-values.js';
import { openAIMessageContentText } from '../../openai-api/message-content.js';
import { sseData, sseTransform } from '../../http/streams.js';

export const anthropicTranslator: GatewayProviderTranslator = {
  path(input) {
    return isAnthropicMessagesCompatible(input.attempt.path) ? '/messages' : input.attempt.path;
  },
  body(input) {
    const replaced = replaceModel(input.bodyText, input.attempt.upstreamModel, input.body);
    if (isResponses(input.attempt.path)) {
      return JSON.stringify(openAIResponsesToAnthropic(replaced, input.attempt.upstreamModel));
    }
    if (!isChatCompletions(input.attempt.path)) return replaced;
    return JSON.stringify(openAIChatToAnthropic(replaced, input.attempt.upstreamModel));
  },
  async mapResponse(response, attempt) {
    if (!isAnthropicMessagesCompatible(attempt.path) || !response.ok) return response;
    if (isEventStream(response.headers)) {
      const mapped = mapAnthropicStreamToOpenAI(response, attempt);
      return isResponses(attempt.path)
        ? mapChatCompletionStreamToResponses(mapped, attempt.upstreamModel)
        : mapped;
    }

    const text = await response.text();
    const bodyText = isResponses(attempt.path)
      ? chatCompletionToResponsesBody(
          mapAnthropicMessageToOpenAI(text, attempt.upstreamModel),
          attempt.upstreamModel,
        )
      : mapAnthropicMessageToOpenAI(text, attempt.upstreamModel);
    return new Response(bodyText, {
      status: response.status,
      statusText: response.statusText,
      headers: headersForTranslatedBody(response.headers),
    });
  },
  responseShape(attempt) {
    return isAnthropicMessagesCompatible(attempt.path) ? 'openai' : attempt.provider;
  },
};

function isAnthropicMessagesCompatible(path: string): boolean {
  return isChatCompletions(path) || isResponses(path);
}

function openAIChatToAnthropic(bodyText: string, model: string | null): Record<string, unknown> {
  const parsed = parseObject(bodyText);
  const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
  const system = messages
    .filter((message) => parseObject(message).role === 'system')
    .map((message) => openAIMessageContentText(parseObject(message).content))
    .filter(Boolean)
    .join('\n\n');
  const anthropicMessages = messages
    .map(anthropicMessage)
    .filter((message): message is Record<string, unknown> => Boolean(message));

  return compactObject({
    model: model ?? stringValue(parsed.model),
    messages: anthropicMessages,
    system: system || undefined,
    max_tokens:
      numberValue(parsed.max_tokens) ??
      numberValue(parsed.max_completion_tokens) ??
      numberValue(parsed.max_output_tokens) ??
      1024,
    stream: typeof parsed.stream === 'boolean' ? parsed.stream : undefined,
    temperature: numberValue(parsed.temperature),
    top_p: numberValue(parsed.top_p),
    stop_sequences: Array.isArray(parsed.stop) ? parsed.stop : undefined,
    tools: anthropicTools(parsed.tools),
    tool_choice: anthropicToolChoice(parsed.tool_choice, parsed.parallel_tool_calls),
  });
}

function openAIResponsesToAnthropic(
  bodyText: string,
  model: string | null,
): Record<string, unknown> {
  return openAIChatToAnthropic(
    JSON.stringify(openAIResponsesToChatCompletion(bodyText, model)),
    model,
  );
}

function mapAnthropicMessageToOpenAI(bodyText: string, fallbackModel: string | null): string {
  const body = parseObject(bodyText);
  if (!Object.keys(body).length) return bodyText;
  const content = Array.isArray(body.content)
    ? body.content
        .map((part) => parseObject(part))
        .filter((part) => part.type === 'text')
        .map((part) => stringValue(part.text))
        .filter(Boolean)
        .join('')
    : '';
  const toolCalls = Array.isArray(body.content)
    ? body.content
        .map((part, index) => anthropicToolUseToOpenAI(parseObject(part), index))
        .filter((toolCall): toolCall is Record<string, unknown> => Boolean(toolCall))
    : [];
  return JSON.stringify({
    id: stringValue(body.id) ?? createGatewayResponsesMessageId(),
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: stringValue(body.model) ?? fallbackModel,
    choices: [
      {
        index: 0,
        message: compactObject({
          role: 'assistant',
          content,
          tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
        }),
        finish_reason: anthropicStopReasonToOpenAI(stringValue(body.stop_reason) ?? 'end_turn'),
      },
    ],
    usage: anthropicUsageToOpenAI(parseObject(body.usage)),
  });
}

function anthropicUsageToOpenAI(usage: Record<string, unknown>): Record<string, unknown> {
  const inputTokens = numberValue(usage.input_tokens);
  const outputTokens = numberValue(usage.output_tokens);
  const cacheCreationInputTokens = numberValue(usage.cache_creation_input_tokens);
  const cacheReadInputTokens = numberValue(usage.cache_read_input_tokens);
  const promptTokens = sumOptionalNumbers([
    inputTokens,
    cacheCreationInputTokens,
    cacheReadInputTokens,
  ]);
  return compactObject({
    prompt_tokens: promptTokens,
    completion_tokens: outputTokens,
    total_tokens:
      promptTokens !== undefined && outputTokens !== undefined
        ? promptTokens + outputTokens
        : undefined,
    cache_creation_input_tokens: cacheCreationInputTokens,
    cache_read_input_tokens: cacheReadInputTokens,
    prompt_tokens_details:
      cacheReadInputTokens !== undefined ? { cached_tokens: cacheReadInputTokens } : undefined,
  });
}

interface AnthropicStreamState {
  id: string;
  model: string | null;
  created: number;
  sentRole: boolean;
  toolCallIndexes: Record<number, number>;
}

function mapAnthropicStreamToOpenAI(response: Response, attempt: GatewayAttempt): Response {
  if (!response.body) return response;

  const state: AnthropicStreamState = {
    id: createGatewayChatCompletionId(),
    model: attempt.upstreamModel,
    created: Math.floor(Date.now() / 1000),
    sentRole: false,
    toolCallIndexes: {},
  };

  const stream = response.body.pipeThrough(
    sseTransform(
      (block) => mapAnthropicSseBlock(block, state),
      () => [],
    ),
  );

  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers: headersForTranslatedBody(response.headers),
  });
}

function mapAnthropicSseBlock(block: string, state: AnthropicStreamState): string[] {
  const data = sseData(block);
  if (!data || data === '[DONE]') return [];

  const event = parseObject(data);
  const type = stringValue(event.type);
  if (!type || type === 'ping') return [];

  const outputs: string[] = [];
  if (type === 'message_start') {
    const message = parseObject(event.message);
    state.id = stringValue(message.id) ?? state.id;
    state.model = stringValue(message.model) ?? state.model;
    if (!state.sentRole) {
      outputs.push(
        openAIStreamChunk(
          state,
          { role: 'assistant' },
          {
            usage: anthropicUsageToOpenAI(parseObject(message.usage)),
          },
        ),
      );
      state.sentRole = true;
    }
    return outputs;
  }

  if (type === 'content_block_start') {
    const contentBlock = parseObject(event.content_block);
    const blockType = stringValue(contentBlock.type);
    if (blockType === 'tool_use') {
      const blockIndex = numberValue(event.index) ?? Object.keys(state.toolCallIndexes).length;
      const toolCallIndex = Object.keys(state.toolCallIndexes).length;
      state.toolCallIndexes[blockIndex] = toolCallIndex;
      outputs.push(
        openAIStreamChunk(state, {
          tool_calls: [anthropicToolUseDelta(contentBlock, toolCallIndex)],
        }),
      );
      return outputs;
    }
    const text = stringValue(contentBlock.text);
    if (text) outputs.push(openAIStreamChunk(state, { content: text }));
    return outputs;
  }

  if (type === 'content_block_delta') {
    const delta = parseObject(event.delta);
    const text = stringValue(delta.text);
    if (text) outputs.push(openAIStreamChunk(state, { content: text }));
    const partialJson = stringValue(delta.partial_json);
    if (partialJson) {
      const blockIndex = numberValue(event.index) ?? 0;
      const toolCallIndex = state.toolCallIndexes[blockIndex] ?? 0;
      outputs.push(
        openAIStreamChunk(state, {
          tool_calls: [
            {
              index: toolCallIndex,
              function: { arguments: partialJson },
            },
          ],
        }),
      );
    }
    return outputs;
  }

  if (type === 'message_delta') {
    const delta = parseObject(event.delta);
    const stopReason = stringValue(delta.stop_reason);
    if (stopReason) {
      outputs.push(
        openAIStreamChunk(
          state,
          {},
          {
            finish_reason: anthropicStopReasonToOpenAI(stopReason),
            usage: anthropicUsageToOpenAI(parseObject(event.usage)),
          },
        ),
      );
    }
    return outputs;
  }

  if (type === 'message_stop') return ['data: [DONE]\n\n'];

  if (type === 'error') {
    outputs.push(openAIStreamChunk(state, {}, { finish_reason: 'error' }));
    outputs.push('data: [DONE]\n\n');
  }
  return outputs;
}

function anthropicStopReasonToOpenAI(value: string): string {
  if (value === 'end_turn' || value === 'stop_sequence') return 'stop';
  if (value === 'max_tokens') return 'length';
  if (value === 'tool_use') return 'tool_calls';
  return value;
}

function anthropicMessage(message: unknown): Record<string, unknown> | null {
  const record = parseObject(message);
  const role = stringValue(record.role);
  if (role === 'user') return { role: 'user', content: anthropicMessageContent(record.content) };
  if (role === 'assistant') {
    const content = anthropicContentParts(record.content);
    const toolUses = anthropicToolUseBlocks(record.tool_calls);
    return {
      role: 'assistant',
      content:
        toolUses.length > 0
          ? [...content, ...toolUses]
          : typeof record.content === 'string'
            ? record.content
            : content,
    };
  }
  if (role === 'tool') {
    return {
      role: 'user',
      content: [
        compactObject({
          type: 'tool_result',
          tool_use_id: stringValue(record.tool_call_id),
          content: openAIMessageContentText(record.content) || stringValue(record.content) || '',
        }),
      ],
    };
  }
  return null;
}

function anthropicMessageContent(content: unknown): unknown {
  if (typeof content === 'string') return content;
  return anthropicContentParts(content);
}

function anthropicContentParts(content: unknown): Array<Record<string, unknown>> {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : [];
  if (!Array.isArray(content)) return [];
  return content
    .map((part): Record<string, unknown> => {
      const record = parseObject(part);
      const type = stringValue(record.type);
      if (type === 'text' || type === 'input_text') {
        return { type: 'text', text: stringValue(record.text) ?? '' };
      }
      if (type === 'image_url' || type === 'input_image') {
        const imageUrl =
          stringValue(record.image_url) ?? stringValue(parseObject(record.image_url).url);
        return anthropicImagePart(imageUrl);
      }
      return {};
    })
    .filter((part) => Object.keys(part).length > 0);
}

function anthropicImagePart(url: string | undefined): Record<string, unknown> {
  if (!url) return {};
  const dataUri = parseDataUri(url);
  if (dataUri) {
    return {
      type: 'image',
      source: {
        type: 'base64',
        media_type: dataUri.mimeType,
        data: dataUri.data,
      },
    };
  }
  return {
    type: 'image',
    source: { type: 'url', url },
  };
}

function anthropicTools(tools: unknown): Array<Record<string, unknown>> | undefined {
  if (!Array.isArray(tools)) return undefined;
  const mapped = tools
    .map((tool): Record<string, unknown> => {
      const record = parseObject(tool);
      if (record.input_schema) return record;
      if (record.type !== 'function') return {};
      const fn = parseObject(record.function);
      const name = stringValue(fn.name);
      if (!name) return {};
      return compactObject({
        name,
        description: stringValue(fn.description),
        input_schema: anthropicInputSchema(parseObject(fn.parameters)),
      });
    })
    .filter((tool) => Object.keys(tool).length > 0);
  return mapped.length > 0 ? mapped : undefined;
}

function anthropicInputSchema(schema: Record<string, unknown>): Record<string, unknown> {
  return {
    ...schema,
    type: 'object',
    properties: parseObject(schema.properties),
  };
}

function anthropicToolChoice(
  toolChoice: unknown,
  parallelToolCalls: unknown,
): Record<string, unknown> | undefined {
  const disableParallelToolUse =
    typeof parallelToolCalls === 'boolean' ? !parallelToolCalls : undefined;
  let mapped: Record<string, unknown> | undefined;
  if (toolChoice === 'auto') mapped = { type: 'auto' };
  else if (toolChoice === 'required') mapped = { type: 'any' };
  else if (toolChoice === 'none') mapped = { type: 'none' };
  else {
    const record = parseObject(toolChoice);
    const type = stringValue(record.type);
    if (type === 'function') {
      const name = stringValue(parseObject(record.function).name);
      if (name) mapped = { type: 'tool', name };
    } else if (type === 'auto' || type === 'any' || type === 'none' || type === 'tool') {
      mapped = record;
    }
  }
  if (!mapped && disableParallelToolUse === undefined) return undefined;
  return compactObject({
    ...(mapped ?? { type: 'auto' }),
    disable_parallel_tool_use: disableParallelToolUse,
  });
}

function anthropicToolUseBlocks(toolCalls: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(toolCalls)) return [];
  return toolCalls
    .map((toolCall): Record<string, unknown> => {
      const record = parseObject(toolCall);
      const fn = parseObject(record.function);
      const name = stringValue(fn.name);
      if (!name) return {};
      return compactObject({
        type: 'tool_use',
        id: stringValue(record.id) ?? createGatewayAnthropicToolUseId(),
        name,
        input: parseOpenAIToolArguments(fn.arguments),
      });
    })
    .filter((block) => Object.keys(block).length > 0);
}

function anthropicToolUseToOpenAI(
  contentBlock: Record<string, unknown>,
  _index: number,
): Record<string, unknown> | null {
  void _index;
  if (contentBlock.type !== 'tool_use') return null;
  const name = stringValue(contentBlock.name);
  if (!name) return null;
  return {
    id: stringValue(contentBlock.id) ?? createGatewayToolCallId(),
    type: 'function',
    function: {
      name,
      arguments: JSON.stringify(parseObject(contentBlock.input)),
    },
  };
}

function anthropicToolUseDelta(
  contentBlock: Record<string, unknown>,
  index: number,
): Record<string, unknown> {
  return compactObject({
    index,
    id: stringValue(contentBlock.id),
    type: 'function',
    function: compactObject({
      name: stringValue(contentBlock.name),
      arguments:
        Object.keys(parseObject(contentBlock.input)).length > 0
          ? JSON.stringify(parseObject(contentBlock.input))
          : '',
    }),
  });
}
