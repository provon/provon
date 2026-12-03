import {
  createGatewayFunctionCallItemId,
  createGatewayResponseMessageItemId,
  createGatewayResponsesId,
  createGatewayToolCallId,
} from './object-ids.js';
import {
  booleanValue,
  compactObject,
  numberValue,
  parseObject,
  stringValue,
} from '../http/json.js';
import { GatewayRequestRejectedError } from '../request/error.js';

export function openAIResponsesToChatCompletion(
  bodyText: string,
  model: string | null,
): Record<string, unknown> {
  const unsupported = unsupportedOpenAIResponsesBridgeFields(bodyText);
  if (unsupported.length > 0) {
    throw new GatewayRequestRejectedError(
      'GATEWAY_RESPONSES_BRIDGE_UNSUPPORTED',
      `The stateless Responses compatibility layer does not support: ${unsupported.join(', ')}.`,
    );
  }
  const parsed = parseObject(bodyText);
  const messages = responsesInputMessages(parsed.input);
  const instructions = stringValue(parsed.instructions);
  const responseFormat = responsesTextFormatToChatResponseFormat(parsed.text);
  return compactObject({
    model: model ?? stringValue(parsed.model),
    messages: [...(instructions ? [{ role: 'system', content: instructions }] : []), ...messages],
    stream: booleanValue(parsed.stream),
    temperature: numberValue(parsed.temperature),
    top_p: numberValue(parsed.top_p),
    max_tokens: numberValue(parsed.max_output_tokens),
    tools: responsesToolsToChatTools(parsed.tools),
    tool_choice: responsesToolChoiceToChatToolChoice(parsed.tool_choice),
    parallel_tool_calls: booleanValue(parsed.parallel_tool_calls),
    response_format: responseFormat,
    metadata: parsed.metadata,
  });
}

function unsupportedOpenAIResponsesBridgeFields(bodyText: string): string[] {
  const body = parseObject(bodyText);
  const unsupported = new Set<string>();
  if (body.previous_response_id !== undefined && body.previous_response_id !== null) {
    unsupported.add('previous_response_id');
  }
  if (body.conversation !== undefined && body.conversation !== null) {
    unsupported.add('conversation');
  }
  if (body.background === true) unsupported.add('background');
  if (body.store === true) unsupported.add('store');
  if (body.prompt !== undefined && body.prompt !== null) unsupported.add('prompt');
  if (body.reasoning !== undefined && body.reasoning !== null) unsupported.add('reasoning');
  if (Array.isArray(body.include) && body.include.length > 0) unsupported.add('include');

  for (const tool of Array.isArray(body.tools) ? body.tools : []) {
    const type = stringValue(parseObject(tool).type);
    if (type && type !== 'function') unsupported.add(`tools.${type}`);
  }
  collectUnsupportedResponsesInput(body.input, unsupported);
  return [...unsupported];
}

export function chatCompletionToResponsesBody(
  bodyText: string,
  fallbackModel: string | null,
): string {
  const body = parseObject(bodyText);
  if (!Object.keys(body).length) return bodyText;
  const choices = Array.isArray(body.choices) ? body.choices : [];
  const output = choices
    .map((choice) => {
      const message = parseObject(parseObject(choice).message);
      const content = chatContentToResponsesContent(message.content);
      const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      return [
        ...(content.length > 0 || toolCalls.length === 0
          ? [
              compactObject({
                id: createGatewayResponseMessageItemId(),
                type: 'message',
                status: 'completed',
                role: stringValue(message.role) ?? 'assistant',
                content,
              }),
            ]
          : []),
        ...toolCalls.map(responsesFunctionCallOutputItem),
      ];
    })
    .flat()
    .filter((item) => Object.keys(item).length > 0);
  const outputText = output
    .flatMap((item) => (Array.isArray(item.content) ? item.content : []))
    .map((part) => stringValue(parseObject(part).text))
    .filter(Boolean)
    .join('');
  const finishReasons = choices
    .map((choice) => stringValue(parseObject(choice).finish_reason))
    .filter(Boolean);
  const incompleteReason = finishReasons.includes('content_filter')
    ? 'content_filter'
    : finishReasons.includes('length')
      ? 'max_output_tokens'
      : null;
  return JSON.stringify({
    id: stringValue(body.id) ?? createGatewayResponsesId(),
    object: 'response',
    created_at: Math.floor(Date.now() / 1000),
    status: incompleteReason ? 'incomplete' : 'completed',
    incomplete_details: incompleteReason ? { reason: incompleteReason } : null,
    model: stringValue(body.model) ?? fallbackModel,
    output,
    output_text: outputText,
    usage: openAIChatUsageToResponses(parseObject(body.usage)),
  });
}

export function openAIChatUsageToResponses(
  usage: Record<string, unknown>,
): Record<string, unknown> {
  const inputTokens = numberValue(usage.prompt_tokens) ?? numberValue(usage.input_tokens);
  const outputTokens = numberValue(usage.completion_tokens) ?? numberValue(usage.output_tokens);
  const promptDetails = parseObject(usage.prompt_tokens_details);
  const completionDetails = parseObject(usage.completion_tokens_details);
  const inputTokenDetails = compactObject({
    cached_tokens: numberValue(promptDetails.cached_tokens),
  });
  const outputTokenDetails = compactObject({
    reasoning_tokens: numberValue(completionDetails.reasoning_tokens),
  });
  return compactObject({
    input_tokens: inputTokens,
    input_tokens_details: Object.keys(inputTokenDetails).length > 0 ? inputTokenDetails : undefined,
    output_tokens: outputTokens,
    output_tokens_details:
      Object.keys(outputTokenDetails).length > 0 ? outputTokenDetails : undefined,
    total_tokens:
      numberValue(usage.total_tokens) ??
      (inputTokens !== undefined && outputTokens !== undefined
        ? inputTokens + outputTokens
        : undefined),
  });
}

function responsesInputMessages(input: unknown): Array<Record<string, unknown>> {
  if (typeof input === 'string') return [{ role: 'user', content: input }];
  if (!Array.isArray(input)) return [];
  const messages: Array<Record<string, unknown>> = [];
  for (const item of input) {
    const message = responsesInputMessage(item);
    if (!message) continue;
    appendResponsesInputMessage(messages, message);
  }
  return messages;
}

function appendResponsesInputMessage(
  messages: Array<Record<string, unknown>>,
  message: Record<string, unknown>,
): void {
  if (message.role !== 'assistant' || !Array.isArray(message.tool_calls)) {
    messages.push(message);
    return;
  }

  const previous = messages.at(-1);
  if (previous?.role !== 'assistant') {
    messages.push(message);
    return;
  }

  previous.tool_calls = [
    ...(Array.isArray(previous.tool_calls) ? previous.tool_calls : []),
    ...message.tool_calls,
  ];
}

function responsesInputMessage(item: unknown): Record<string, unknown> | null {
  if (typeof item === 'string') return { role: 'user', content: item };
  const record = parseObject(item);
  const type = stringValue(record.type);
  if (type === 'function_call_output') {
    return compactObject({
      role: 'tool',
      tool_call_id: stringValue(record.call_id),
      content: stringValue(record.output) ?? '',
    });
  }
  if (type === 'function_call') {
    return compactObject({
      role: 'assistant',
      content: '',
      tool_calls: [
        {
          id: stringValue(record.call_id) ?? createGatewayToolCallId(),
          type: 'function',
          function: {
            name: stringValue(record.name) ?? '',
            arguments: stringValue(record.arguments) ?? '{}',
          },
        },
      ],
    });
  }
  const role = stringValue(record.role) ?? (type === 'message' ? 'user' : undefined);
  if (!role) return null;
  return compactObject({
    role,
    content: responsesContentToChatContent(record.content ?? record.text),
  });
}

function responsesContentToChatContent(content: unknown): unknown {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = content
    .map((part) => {
      const record = parseObject(part);
      const type = stringValue(record.type);
      if (type === 'input_text' || type === 'output_text' || type === 'text') {
        return { type: 'text', text: stringValue(record.text) ?? '' };
      }
      if (type === 'input_image' || type === 'image_url') {
        const imageUrl =
          stringValue(record.image_url) ?? stringValue(parseObject(record.image_url).url);
        const detail =
          stringValue(record.detail) ?? stringValue(parseObject(record.image_url).detail);
        return imageUrl
          ? {
              type: 'image_url',
              image_url: compactObject({ url: imageUrl, detail }),
            }
          : null;
      }
      return null;
    })
    .filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.every((part) => parseObject(part).type === 'text')) {
    return parts.map((part) => stringValue(parseObject(part).text) ?? '').join('');
  }
  return parts;
}

function chatContentToResponsesContent(content: unknown): Array<Record<string, unknown>> {
  if (typeof content === 'string') {
    return content ? [{ type: 'output_text', text: content, annotations: [] }] : [];
  }
  if (!Array.isArray(content)) return [];
  return content
    .map((part): Record<string, unknown> | null => {
      const record = parseObject(part);
      const text = stringValue(record.text) ?? stringValue(record.content);
      return text ? { type: 'output_text', text, annotations: [] } : null;
    })
    .filter((part): part is Record<string, unknown> => Boolean(part));
}

function responsesFunctionCallOutputItem(toolCall: unknown): Record<string, unknown> {
  const record = parseObject(toolCall);
  const fn = parseObject(record.function);
  return compactObject({
    id: createGatewayFunctionCallItemId(),
    type: 'function_call',
    status: 'completed',
    call_id: stringValue(record.id) ?? createGatewayToolCallId(),
    name: stringValue(fn.name),
    arguments: stringValue(fn.arguments) ?? '{}',
  });
}

function responsesToolsToChatTools(tools: unknown): unknown[] | undefined {
  if (!Array.isArray(tools)) return undefined;
  return tools.map((tool) => {
    const record = parseObject(tool);
    if (record.type !== 'function' || record.function) return record;
    return {
      type: 'function',
      function: compactObject({
        name: stringValue(record.name),
        description: stringValue(record.description),
        parameters: record.parameters,
        strict: booleanValue(record.strict),
      }),
    };
  });
}

function responsesToolChoiceToChatToolChoice(toolChoice: unknown): unknown {
  const record = parseObject(toolChoice);
  if (record.type !== 'function' || !stringValue(record.name)) return toolChoice;
  return {
    type: 'function',
    function: { name: stringValue(record.name) },
  };
}

function responsesTextFormatToChatResponseFormat(
  text: unknown,
): Record<string, unknown> | undefined {
  const format = parseObject(parseObject(text).format);
  const type = stringValue(format.type);
  if (type === 'json_object') return { type };
  if (type !== 'json_schema') return undefined;
  return {
    type,
    json_schema: compactObject({
      name: stringValue(format.name),
      description: stringValue(format.description),
      schema: format.schema,
      strict: booleanValue(format.strict),
    }),
  };
}

function collectUnsupportedResponsesInput(input: unknown, unsupported: Set<string>): void {
  if (!Array.isArray(input)) return;
  for (const item of input) {
    if (typeof item === 'string') continue;
    const record = parseObject(item);
    const type = stringValue(record.type);
    if (type && type !== 'message' && type !== 'function_call' && type !== 'function_call_output') {
      unsupported.add(`input.${type}`);
      continue;
    }
    if (!Array.isArray(record.content)) continue;
    for (const part of record.content) {
      const partType = stringValue(parseObject(part).type);
      if (
        partType &&
        partType !== 'input_text' &&
        partType !== 'output_text' &&
        partType !== 'text' &&
        partType !== 'input_image' &&
        partType !== 'image_url'
      ) {
        unsupported.add(`input.content.${partType}`);
      }
    }
  }
}
