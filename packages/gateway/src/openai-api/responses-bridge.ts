import {
  createGatewayFunctionCallItemId,
  createGatewayResponsesId,
  createGatewayResponsesMessageId,
  createGatewayToolCallId,
} from './object-ids.js';
import { headersForTranslatedBody } from '../http/headers.js';
import { openAIChatUsageToResponses } from '../openai-api/responses.js';
import { numberValue, parseObject, stringValue } from '../http/json.js';
import { sseData, sseTransform } from '../http/streams.js';

interface ResponsesMessageStreamItem {
  id: string;
  outputIndex: number;
  text: string;
  contentStarted: boolean;
}

interface ResponsesFunctionStreamItem {
  id: string;
  callId: string;
  name: string;
  arguments: string;
  outputIndex: number;
}

interface ResponsesBridgeStreamState {
  responseId: string;
  model: string | null;
  createdAt: number;
  sequenceNumber: number;
  started: boolean;
  completed: boolean;
  nextOutputIndex: number;
  message: ResponsesMessageStreamItem | null;
  toolCalls: Map<number, ResponsesFunctionStreamItem>;
  finishReason: string | null;
  usage: Record<string, unknown>;
}

export function mapChatCompletionStreamToResponses(
  response: Response,
  fallbackModel: string | null,
): Response {
  if (!response.body) return response;
  const state: ResponsesBridgeStreamState = {
    responseId: createGatewayResponsesId(),
    model: fallbackModel,
    createdAt: Math.floor(Date.now() / 1000),
    sequenceNumber: 0,
    started: false,
    completed: false,
    nextOutputIndex: 0,
    message: null,
    toolCalls: new Map(),
    finishReason: null,
    usage: {},
  };
  const stream = response.body.pipeThrough(
    sseTransform(
      (block) => mapChatCompletionSseBlockToResponses(block, state),
      () => finishResponsesStream(state),
    ),
  );
  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers: headersForTranslatedBody(response.headers),
  });
}

function mapChatCompletionSseBlockToResponses(
  block: string,
  state: ResponsesBridgeStreamState,
): string[] {
  const data = sseData(block);
  if (!data) return [];
  if (data === '[DONE]') return finishResponsesStream(state);

  const chunk = parseObject(data);
  const chunkId = stringValue(chunk.id);
  if (chunkId && !state.started) state.responseId = responsesIdFromChatCompletionId(chunkId);
  state.model = stringValue(chunk.model) ?? state.model;
  state.createdAt = numberValue(chunk.created) ?? state.createdAt;
  const outputs = startResponsesStream(state);

  const usage = parseObject(chunk.usage);
  if (Object.keys(usage).length > 0) state.usage = usage;
  const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
  for (const choiceValue of choices) {
    const choice = parseObject(choiceValue);
    const delta = parseObject(choice.delta);
    if (typeof delta.content === 'string' && delta.content.length > 0) {
      const message = ensureResponsesMessage(state, outputs);
      ensureResponsesTextPart(state, message, outputs);
      message.text += delta.content;
      outputs.push(
        responsesStreamEvent(state, 'response.output_text.delta', {
          item_id: message.id,
          output_index: message.outputIndex,
          content_index: 0,
          delta: delta.content,
          logprobs: [],
        }),
      );
    }

    const toolCalls = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
    for (const toolCallValue of toolCalls) {
      const toolCall = parseObject(toolCallValue);
      const toolIndex = numberValue(toolCall.index) ?? 0;
      const fn = parseObject(toolCall.function);
      const item = ensureResponsesFunctionCall(state, outputs, toolIndex, toolCall, fn);
      item.callId = stringValue(toolCall.id) ?? item.callId;
      item.name = stringValue(fn.name) ?? item.name;
      const argumentsDelta = typeof fn.arguments === 'string' ? fn.arguments : '';
      if (argumentsDelta) {
        item.arguments += argumentsDelta;
        outputs.push(
          responsesStreamEvent(state, 'response.function_call_arguments.delta', {
            item_id: item.id,
            output_index: item.outputIndex,
            delta: argumentsDelta,
          }),
        );
      }
    }
    state.finishReason = stringValue(choice.finish_reason) ?? state.finishReason;
  }
  return outputs;
}

function startResponsesStream(state: ResponsesBridgeStreamState): string[] {
  if (state.started) return [];
  state.started = true;
  return [
    responsesStreamEvent(state, 'response.created', {
      response: responsesStreamSnapshot(state, 'in_progress'),
    }),
    responsesStreamEvent(state, 'response.in_progress', {
      response: responsesStreamSnapshot(state, 'in_progress'),
    }),
  ];
}

function ensureResponsesMessage(
  state: ResponsesBridgeStreamState,
  outputs: string[],
): ResponsesMessageStreamItem {
  if (state.message) return state.message;
  const message = {
    id: createGatewayResponsesMessageId(),
    outputIndex: state.nextOutputIndex,
    text: '',
    contentStarted: false,
  };
  state.nextOutputIndex += 1;
  state.message = message;
  outputs.push(
    responsesStreamEvent(state, 'response.output_item.added', {
      output_index: message.outputIndex,
      item: responsesMessageItem(message, 'in_progress'),
    }),
  );
  return message;
}

function ensureResponsesTextPart(
  state: ResponsesBridgeStreamState,
  message: ResponsesMessageStreamItem,
  outputs: string[],
): void {
  if (message.contentStarted) return;
  message.contentStarted = true;
  outputs.push(
    responsesStreamEvent(state, 'response.content_part.added', {
      item_id: message.id,
      output_index: message.outputIndex,
      content_index: 0,
      part: { type: 'output_text', text: '', annotations: [], logprobs: [] },
    }),
  );
}

function ensureResponsesFunctionCall(
  state: ResponsesBridgeStreamState,
  outputs: string[],
  index: number,
  toolCall: Record<string, unknown>,
  fn: Record<string, unknown>,
): ResponsesFunctionStreamItem {
  const existing = state.toolCalls.get(index);
  if (existing) return existing;
  const callId = stringValue(toolCall.id) ?? createGatewayToolCallId();
  const item = {
    id: createGatewayFunctionCallItemId(),
    callId,
    name: stringValue(fn.name) ?? '',
    arguments: '',
    outputIndex: state.nextOutputIndex,
  };
  state.nextOutputIndex += 1;
  state.toolCalls.set(index, item);
  outputs.push(
    responsesStreamEvent(state, 'response.output_item.added', {
      output_index: item.outputIndex,
      item: responsesFunctionItem(item, 'in_progress'),
    }),
  );
  return item;
}

function finishResponsesStream(state: ResponsesBridgeStreamState): string[] {
  if (state.completed) return [];
  const outputs = startResponsesStream(state);
  state.completed = true;

  if (!state.message && state.toolCalls.size === 0) ensureResponsesMessage(state, outputs);
  if (state.message) {
    if (state.message.contentStarted) {
      outputs.push(
        responsesStreamEvent(state, 'response.output_text.done', {
          item_id: state.message.id,
          output_index: state.message.outputIndex,
          content_index: 0,
          text: state.message.text,
          logprobs: [],
        }),
        responsesStreamEvent(state, 'response.content_part.done', {
          item_id: state.message.id,
          output_index: state.message.outputIndex,
          content_index: 0,
          part: {
            type: 'output_text',
            text: state.message.text,
            annotations: [],
            logprobs: [],
          },
        }),
      );
    }
    outputs.push(
      responsesStreamEvent(state, 'response.output_item.done', {
        output_index: state.message.outputIndex,
        item: responsesMessageItem(state.message, 'completed'),
      }),
    );
  }
  for (const item of sortedResponsesFunctionItems(state)) {
    outputs.push(
      responsesStreamEvent(state, 'response.function_call_arguments.done', {
        item_id: item.id,
        output_index: item.outputIndex,
        name: item.name,
        arguments: item.arguments,
      }),
      responsesStreamEvent(state, 'response.output_item.done', {
        output_index: item.outputIndex,
        item: responsesFunctionItem(item, 'completed'),
      }),
    );
  }

  const status = isIncompleteFinishReason(state.finishReason) ? 'incomplete' : 'completed';
  outputs.push(
    responsesStreamEvent(state, `response.${status}`, {
      response: responsesStreamSnapshot(state, status),
    }),
  );
  return outputs;
}

function responsesStreamSnapshot(
  state: ResponsesBridgeStreamState,
  status: 'in_progress' | 'completed' | 'incomplete',
): Record<string, unknown> {
  const outputItems = [
    ...(state.message
      ? [
          {
            outputIndex: state.message.outputIndex,
            item: responsesMessageItem(state.message, responseItemStatus(status)),
          },
        ]
      : []),
    ...sortedResponsesFunctionItems(state).map((item) => ({
      outputIndex: item.outputIndex,
      item: responsesFunctionItem(item, responseItemStatus(status)),
    })),
  ].sort((left, right) => left.outputIndex - right.outputIndex);
  const usage = openAIChatUsageToResponses(state.usage);
  return {
    id: state.responseId,
    object: 'response',
    created_at: state.createdAt,
    status,
    error: null,
    incomplete_details:
      status === 'incomplete' ? { reason: incompleteReason(state.finishReason) } : null,
    model: state.model,
    output: outputItems.map(({ item }) => item),
    output_text: state.message?.text ?? '',
    usage: Object.keys(usage).length > 0 ? usage : null,
  };
}

function responsesMessageItem(
  message: ResponsesMessageStreamItem,
  status: 'in_progress' | 'completed',
): Record<string, unknown> {
  return {
    id: message.id,
    type: 'message',
    status,
    role: 'assistant',
    content: message.contentStarted
      ? [
          {
            type: 'output_text',
            text: message.text,
            annotations: [],
            logprobs: [],
          },
        ]
      : [],
  };
}

function responsesFunctionItem(
  item: ResponsesFunctionStreamItem,
  status: 'in_progress' | 'completed',
): Record<string, unknown> {
  return {
    id: item.id,
    type: 'function_call',
    status,
    call_id: item.callId,
    name: item.name,
    arguments: item.arguments,
  };
}

function sortedResponsesFunctionItems(
  state: ResponsesBridgeStreamState,
): ResponsesFunctionStreamItem[] {
  return [...state.toolCalls.values()].sort((left, right) => left.outputIndex - right.outputIndex);
}

function responsesStreamEvent(
  state: ResponsesBridgeStreamState,
  type: string,
  payload: Record<string, unknown>,
): string {
  const data = {
    type,
    sequence_number: state.sequenceNumber,
    ...payload,
  };
  state.sequenceNumber += 1;
  return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
}

function responseItemStatus(
  responseStatus: 'in_progress' | 'completed' | 'incomplete',
): 'in_progress' | 'completed' {
  return responseStatus === 'in_progress' ? 'in_progress' : 'completed';
}

function responsesIdFromChatCompletionId(id: string): string {
  return id.startsWith('chatcmpl_') ? `resp_${id.slice('chatcmpl_'.length)}` : id;
}

function isIncompleteFinishReason(reason: string | null): boolean {
  return reason === 'length' || reason === 'content_filter';
}

function incompleteReason(reason: string | null): string {
  return reason === 'content_filter' ? 'content_filter' : 'max_output_tokens';
}
