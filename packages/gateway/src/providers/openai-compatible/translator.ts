import { isResponses } from '../endpoints.js';
import { endpointConfigBridgeTarget } from '../endpoint-config.js';
import type { GatewayAttempt } from '../../attempt/types.js';
import type { GatewayProviderTranslator } from '../types.js';
import {
  chatCompletionToResponsesBody,
  openAIResponsesToChatCompletion,
} from '../../openai-api/responses.js';
import { replaceModel, replaceModelBodyInit } from '../../openai-api/request-body.js';
import { headersForTranslatedBody } from '../../http/headers.js';
import { isEventStream } from '../../http/streams.js';
import {
  isRealtimePath,
  normalizeOpenAIRealtimeBody,
  openAIRealtimeHttpPath,
} from '../../openai-api/realtime.js';
import { mapChatCompletionStreamToResponses } from '../../openai-api/responses-bridge.js';

export const openAICompatibleTranslator: GatewayProviderTranslator = {
  path(input) {
    if (isRealtimePath(input.attempt.path)) {
      return openAIRealtimeHttpPath(input.attempt.path, input.attempt.upstreamModel);
    }
    if (isResponsesChatBridge(input.attempt)) return '/chat/completions';
    return input.attempt.path;
  },
  body(input) {
    if (isRealtimePath(input.attempt.path)) {
      return normalizeOpenAIRealtimeBody(
        input.bodyText,
        input.attempt.upstreamModel,
        input.attempt.path,
      );
    }
    const replaced = replaceModel(input.bodyText, input.attempt.upstreamModel, input.body);
    if (!isResponsesChatBridge(input.attempt)) return replaced;
    return JSON.stringify(openAIResponsesToChatCompletion(replaced, input.attempt.upstreamModel));
  },
  bodyInit(input) {
    if (isRealtimePath(input.attempt.path) || isResponsesChatBridge(input.attempt))
      return undefined;
    return replaceModelBodyInit({
      bodyText: input.bodyText,
      ...(input.bodyBytes ? { bodyBytes: input.bodyBytes } : {}),
      ...(input.headers ? { headers: input.headers } : {}),
      model: input.attempt.upstreamModel,
    });
  },
  async mapResponse(response, attempt) {
    if (!isResponsesChatBridge(attempt) || !response.ok) return response;
    if (isEventStream(response.headers)) {
      return mapChatCompletionStreamToResponses(response, attempt.upstreamModel);
    }
    const text = await response.text();
    return new Response(chatCompletionToResponsesBody(text, attempt.upstreamModel), {
      status: response.status,
      statusText: response.statusText,
      headers: headersForTranslatedBody(response.headers),
    });
  },
  responseShape(attempt) {
    return isResponsesChatBridge(attempt) ? 'openai' : attempt.provider;
  },
};

function isResponsesChatBridge(attempt: GatewayAttempt): boolean {
  return (
    isResponses(attempt.path) &&
    attempt.upstream.endpointConfig !== undefined &&
    endpointConfigBridgeTarget(attempt.upstream.endpointConfig, 'responses') === 'chat-completions'
  );
}
