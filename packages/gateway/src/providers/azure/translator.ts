import type { GatewayProviderTranslator } from '../types.js';
import { normalizedPath } from '../endpoints.js';
import { parseObject, stringValue } from '../../http/json.js';
import { removeModel, replaceModel } from '../../openai-api/request-body.js';
import {
  isRealtimePath,
  normalizeOpenAIRealtimeBody,
  openAIRealtimeHttpPath,
} from '../../openai-api/realtime.js';

export const azureTranslator: GatewayProviderTranslator = {
  path(input) {
    if (isRealtimePath(input.attempt.path)) {
      const basePath = openAIRealtimeHttpPath(input.attempt.path, input.attempt.upstreamModel);
      return `/openai/v1${basePath}`;
    }
    const deployment =
      input.attempt.upstreamModel ?? stringValue((input.body ?? parseObject(input.bodyText)).model);
    const apiVersion =
      input.attempt.upstream.headers?.['api-version'] ??
      input.attempt.upstream.headers?.['x-ms-api-version'] ??
      '2024-10-21';
    const sourcePath = normalizedPath(input.attempt.path);
    if (!deployment) return `/openai${sourcePath}?api-version=${encodeURIComponent(apiVersion)}`;
    return `/openai/deployments/${encodeURIComponent(deployment)}${sourcePath}?api-version=${encodeURIComponent(apiVersion)}`;
  },
  body(input) {
    if (isRealtimePath(input.attempt.path)) {
      return normalizeOpenAIRealtimeBody(
        input.bodyText,
        input.attempt.upstreamModel,
        input.attempt.path,
      );
    }
    return removeModel(
      replaceModel(input.bodyText, input.attempt.upstreamModel, input.body),
      input.body ? { ...input.body, model: input.attempt.upstreamModel } : undefined,
    );
  },
  async mapResponse(response) {
    return response;
  },
  responseShape() {
    return 'openai';
  },
};
