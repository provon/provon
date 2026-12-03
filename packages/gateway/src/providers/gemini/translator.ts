import {
  createGatewayChatCompletionId,
  createGatewayToolCallId,
} from '../../openai-api/object-ids.js';
import type { GatewayAttempt } from '../../attempt/types.js';
import type { GatewayProviderTranslator } from '../types.js';
import { isChatCompletions, isEmbeddings, isResponses } from '../endpoints.js';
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
import { parseDataUri, parseOpenAIToolArguments } from '../../openai-api/payload-values.js';
import { openAIMessageContentText } from '../../openai-api/message-content.js';
import { sseData, sseTransform } from '../../http/streams.js';

export const geminiTranslator: GatewayProviderTranslator = {
  path(input) {
    const parsed = input.body ?? parseObject(input.bodyText);
    const model = geminiModelName(input.attempt.upstreamModel ?? stringValue(parsed.model));
    if (isEmbeddings(input.attempt.path)) return `/models/${model}:batchEmbedContents`;
    if (!isGeminiGenerateCompatible(input.attempt.path)) return input.attempt.path;
    const action = booleanValue(parsed.stream)
      ? 'streamGenerateContent?alt=sse'
      : 'generateContent';
    return `/models/${model}:${action}`;
  },
  body(input) {
    const replaced = replaceModel(input.bodyText, input.attempt.upstreamModel, input.body);
    if (isEmbeddings(input.attempt.path)) {
      return JSON.stringify(openAIEmbeddingsToGemini(replaced, input.attempt.upstreamModel));
    }
    if (isResponses(input.attempt.path)) {
      return JSON.stringify(openAIResponsesToGemini(replaced, input.attempt.upstreamModel));
    }
    if (!isChatCompletions(input.attempt.path)) return replaced;
    return JSON.stringify(openAIChatToGemini(replaced));
  },
  async mapResponse(response, attempt) {
    if (!response.ok) return response;
    if (isEmbeddings(attempt.path)) {
      const text = await response.text();
      return new Response(mapGeminiEmbeddingsToOpenAI(text, attempt.upstreamModel), {
        status: response.status,
        statusText: response.statusText,
        headers: headersForTranslatedBody(response.headers),
      });
    }
    if (!isGeminiGenerateCompatible(attempt.path)) return response;
    if (isEventStream(response.headers)) {
      const mapped = mapGeminiStreamToOpenAI(response, attempt);
      return isResponses(attempt.path)
        ? mapChatCompletionStreamToResponses(mapped, attempt.upstreamModel)
        : mapped;
    }

    const text = await response.text();
    const bodyText = isResponses(attempt.path)
      ? chatCompletionToResponsesBody(
          mapGeminiGenerateContentToOpenAI(text, attempt.upstreamModel),
          attempt.upstreamModel,
        )
      : mapGeminiGenerateContentToOpenAI(text, attempt.upstreamModel);
    return new Response(bodyText, {
      status: response.status,
      statusText: response.statusText,
      headers: headersForTranslatedBody(response.headers),
    });
  },
  responseShape(attempt) {
    return isGeminiGenerateCompatible(attempt.path) || isEmbeddings(attempt.path)
      ? 'openai'
      : attempt.provider;
  },
};

function isGeminiGenerateCompatible(path: string): boolean {
  return isChatCompletions(path) || isResponses(path);
}

function openAIResponsesToGemini(bodyText: string, model: string | null): Record<string, unknown> {
  return openAIChatToGemini(JSON.stringify(openAIResponsesToChatCompletion(bodyText, model)));
}

function openAIChatToGemini(bodyText: string): Record<string, unknown> {
  const parsed = parseObject(bodyText);
  const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
  const systemText = messages
    .filter((message) => parseObject(message).role === 'system')
    .map((message) => openAIMessageContentText(parseObject(message).content))
    .filter(Boolean)
    .join('\n\n');
  const contents = messages
    .filter((message) => parseObject(message).role !== 'system')
    .map(geminiContent)
    .filter((content) => content.parts.length > 0);

  const responseFormat = parseObject(parsed.response_format);
  const responseFormatType = stringValue(responseFormat.type);
  const generationConfig = compactObject({
    temperature: numberValue(parsed.temperature),
    topP: numberValue(parsed.top_p),
    topK: numberValue(parsed.top_k),
    maxOutputTokens:
      numberValue(parsed.max_tokens) ??
      numberValue(parsed.max_completion_tokens) ??
      numberValue(parsed.max_output_tokens),
    candidateCount: numberValue(parsed.n),
    stopSequences: stringArray(parsed.stop),
    responseMimeType:
      responseFormatType === 'json_object' || responseFormatType === 'json_schema'
        ? 'application/json'
        : undefined,
    responseSchema: parseObject(responseFormat.json_schema).schema,
  });

  return compactObject({
    contents,
    systemInstruction: systemText
      ? {
          parts: [{ text: systemText }],
        }
      : undefined,
    generationConfig: Object.keys(generationConfig).length > 0 ? generationConfig : undefined,
    tools: geminiTools(parsed),
    toolConfig: geminiToolConfig(parsed.tool_choice),
  });
}

function openAIEmbeddingsToGemini(bodyText: string, model: string | null): Record<string, unknown> {
  const parsed = parseObject(bodyText);
  const inputs = arrayValue(parsed.input).length > 0 ? arrayValue(parsed.input) : [parsed.input];
  const modelName = `models/${geminiModelName(model ?? stringValue(parsed.model))}`;
  return {
    requests: inputs.map((input) => ({
      model: modelName,
      content: {
        parts: [{ text: typeof input === 'string' ? input : JSON.stringify(input ?? '') }],
      },
    })),
  };
}

function mapGeminiGenerateContentToOpenAI(bodyText: string, fallbackModel: string | null): string {
  const body = parseObject(bodyText);
  if (!Object.keys(body).length) return bodyText;
  const candidates = Array.isArray(body.candidates) ? body.candidates : [];
  return JSON.stringify({
    id: createGatewayChatCompletionId(),
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: fallbackModel,
    choices: candidates.map((candidate, index) => geminiCandidateChoice(candidate, index)),
    usage: geminiUsageToOpenAI(parseObject(body.usageMetadata)),
  });
}

function mapGeminiEmbeddingsToOpenAI(bodyText: string, fallbackModel: string | null): string {
  const body = parseObject(bodyText);
  if (!Object.keys(body).length) return bodyText;
  const embeddings = Array.isArray(body.embeddings) ? body.embeddings : [];
  return JSON.stringify({
    object: 'list',
    model: fallbackModel,
    data: embeddings.map((embedding, index) => ({
      object: 'embedding',
      index,
      embedding: arrayValue(parseObject(embedding).values),
    })),
    usage: { prompt_tokens: 0, total_tokens: 0 },
  });
}

function mapGeminiStreamToOpenAI(response: Response, attempt: GatewayAttempt): Response {
  if (!response.body) return response;

  const state = {
    id: createGatewayChatCompletionId(),
    model: attempt.upstreamModel,
    created: Math.floor(Date.now() / 1000),
    done: false,
  };
  const stream = response.body.pipeThrough(
    sseTransform(
      (block) => {
        const event = parseObject(sseData(block));
        if (!Object.keys(event).length) return [];
        const candidates = Array.isArray(event.candidates) ? event.candidates : [];
        const outputs = candidates.flatMap((candidate, index) =>
          geminiStreamCandidateData(candidate, index, state),
        );
        const usage = geminiUsageToOpenAI(parseObject(event.usageMetadata));
        if (usage && outputs.length === 0) {
          outputs.push(openAIStreamChunk(state, {}, { usage }));
        }
        return outputs;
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

function geminiStreamCandidateData(
  candidate: unknown,
  index: number,
  state: { id: string; model: string | null; created: number; done: boolean },
): string[] {
  const record = parseObject(candidate);
  const content = parseObject(record.content);
  const parts = Array.isArray(content.parts) ? content.parts : [];
  const outputs: string[] = [];
  for (const part of parts) {
    const delta = geminiPartDelta(part);
    if (Object.keys(delta).length > 0) outputs.push(openAIStreamChunk(state, delta, { index }));
  }
  const finishReason = geminiFinishReason(stringValue(record.finishReason));
  if (finishReason) {
    outputs.push(openAIStreamChunk(state, {}, { index, finish_reason: finishReason }));
    outputs.push('data: [DONE]\n\n');
    state.done = true;
  }
  return outputs;
}

function geminiCandidateChoice(candidate: unknown, index: number): Record<string, unknown> {
  const record = parseObject(candidate);
  const content = parseObject(record.content);
  const parts = Array.isArray(content.parts) ? content.parts : [];
  const text = parts
    .map((part) => stringValue(parseObject(part).text))
    .filter(Boolean)
    .join('');
  const toolCalls = parts
    .map((part) => geminiFunctionCall(parseObject(parseObject(part).functionCall)))
    .filter((toolCall): toolCall is Record<string, unknown> => Boolean(toolCall));
  return compactObject({
    index,
    message: compactObject({
      role: 'assistant',
      content: text || undefined,
      tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
    }),
    finish_reason: geminiFinishReason(stringValue(record.finishReason)) ?? 'stop',
  });
}

function geminiFunctionCall(functionCall: Record<string, unknown>): Record<string, unknown> | null {
  const name = stringValue(functionCall.name);
  if (!name) return null;
  return {
    id: createGatewayToolCallId(),
    type: 'function',
    function: {
      name,
      arguments: JSON.stringify(parseObject(functionCall.args)),
    },
  };
}

function geminiPartDelta(part: unknown): Record<string, unknown> {
  const record = parseObject(part);
  const text = stringValue(record.text);
  if (text) return { content: text };
  const functionCall = geminiFunctionCall(parseObject(record.functionCall));
  if (functionCall) return { tool_calls: [functionCall] };
  return {};
}

function geminiUsageToOpenAI(usage: Record<string, unknown>): Record<string, unknown> {
  const promptTokens = numberValue(usage.promptTokenCount);
  const completionTokens = numberValue(usage.candidatesTokenCount);
  const totalTokens = numberValue(usage.totalTokenCount);
  return compactObject({
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens:
      totalTokens ??
      (promptTokens !== undefined && completionTokens !== undefined
        ? promptTokens + completionTokens
        : undefined),
  });
}

function geminiFinishReason(value: string | undefined): string | null {
  if (!value) return null;
  if (value === 'STOP') return 'stop';
  if (value === 'MAX_TOKENS') return 'length';
  if (value === 'SAFETY' || value === 'RECITATION') return 'content_filter';
  return value.toLowerCase();
}

function geminiModelName(value: string | undefined | null): string {
  const model = value || 'gemini-2.5-flash';
  return encodeURIComponent(model.replace(/^models\//, ''));
}

function geminiTools(parsed: Record<string, unknown>): Array<Record<string, unknown>> | undefined {
  const tools = Array.isArray(parsed.tools) ? parsed.tools.map(parseObject) : [];
  const functions = Array.isArray(parsed.functions) ? parsed.functions : [];
  const declarations = [
    ...tools
      .filter((tool) => tool.type === 'function')
      .map((tool) => parseObject(tool.function))
      .filter((tool) => Object.keys(tool).length > 0),
    ...functions.map(parseObject).filter((fn) => Object.keys(fn).length > 0),
  ];
  return declarations.length > 0 ? [{ functionDeclarations: declarations }] : undefined;
}

function geminiToolConfig(toolChoice: unknown): Record<string, unknown> | undefined {
  if (toolChoice === 'none') return { functionCallingConfig: { mode: 'NONE' } };
  if (toolChoice === 'auto') return { functionCallingConfig: { mode: 'AUTO' } };
  if (toolChoice === 'required') return { functionCallingConfig: { mode: 'ANY' } };
  const record = parseObject(toolChoice);
  if (record.type === 'function') {
    const name = stringValue(parseObject(record.function).name);
    if (name) {
      return {
        functionCallingConfig: {
          mode: 'ANY',
          allowedFunctionNames: [name],
        },
      };
    }
  }
  return undefined;
}

function geminiContent(message: unknown): { role: string; parts: Array<Record<string, unknown>> } {
  const record = parseObject(message);
  const role = stringValue(record.role);
  if (role === 'tool') {
    return {
      role: 'function',
      parts: [geminiFunctionResponsePart(record)].filter((part) => Object.keys(part).length > 0),
    };
  }
  return {
    role: role === 'assistant' ? 'model' : 'user',
    parts: [...geminiParts(record.content), ...geminiFunctionCallParts(record.tool_calls)],
  };
}

function geminiParts(content: unknown): Array<Record<string, unknown>> {
  if (typeof content === 'string') return content ? [{ text: content }] : [];
  if (!Array.isArray(content)) return [];
  return content
    .map((part) => {
      const record = parseObject(part);
      const type = stringValue(record.type);
      if (type === 'text' || type === 'input_text') return { text: stringValue(record.text) ?? '' };
      if (type === 'image_url') return geminiImagePart(parseObject(record.image_url).url);
      return {};
    })
    .filter((part) => Object.keys(part).length > 0);
}

function geminiFunctionCallParts(toolCalls: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(toolCalls)) return [];
  return toolCalls
    .map((toolCall): Record<string, unknown> => {
      const record = parseObject(toolCall);
      const fn = parseObject(record.function);
      const name = stringValue(fn.name);
      if (!name) return {};
      return {
        functionCall: {
          name,
          args: parseOpenAIToolArguments(fn.arguments),
        },
      };
    })
    .filter((part) => Object.keys(part).length > 0);
}

function geminiFunctionResponsePart(message: Record<string, unknown>): Record<string, unknown> {
  const name =
    stringValue(message.name) ?? stringValue(message.tool_call_id) ?? stringValue(message.call_id);
  if (!name) return {};
  return {
    functionResponse: {
      name,
      response: parseToolResponse(message.content),
    },
  };
}

function geminiImagePart(url: unknown): Record<string, unknown> {
  const value = stringValue(url);
  if (!value) return {};
  const dataUri = parseDataUri(value);
  if (dataUri) return { inlineData: dataUri };
  return { fileData: { fileUri: value } };
}

function parseToolResponse(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    const parsed = parseObject(value);
    return Object.keys(parsed).length > 0 ? parsed : { result: value };
  }
  const record = parseObject(value);
  return Object.keys(record).length > 0 ? record : { result: value ?? null };
}
