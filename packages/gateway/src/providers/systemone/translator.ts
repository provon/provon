import { replaceModel } from '../../openai-api/request-body.js';
import type { GatewayAttempt } from '../../attempt/types.js';
import type { GatewayProviderTranslator } from '../types.js';

/**
 * Translates the public decisions endpoint into a provider's System One API.
 *
 * All supported decision providers share the same request and response shape,
 * so the only provider-specific work is the upstream model id: the public id
 * carries the Gateway provider prefix, while each upstream expects its own
 * namespace.
 */
export const systemOneTranslator: GatewayProviderTranslator = {
  path() {
    return '/v1/systemone';
  },
  body(input) {
    return replaceModel(input.bodyText, upstreamModelForAttempt(input.attempt), input.body);
  },
  mapResponse(response) {
    return Promise.resolve(response);
  },
  responseShape(attempt) {
    return attempt.provider;
  },
};

export function upstreamModelForAttempt(attempt: GatewayAttempt): string | null {
  const model = attempt.upstreamModel?.trim();
  if (!model) return null;
  const withoutProvider = stripProviderPrefix(model, attempt.provider);
  return attempt.provider === 'fastino' ? fastinoUpstreamModel(withoutProvider) : withoutProvider;
}

function stripProviderPrefix(model: string, provider: string): string {
  const prefix = `${provider}/`;
  let value = model;
  while (value.toLowerCase().startsWith(prefix)) value = value.slice(prefix.length);
  return value;
}

/**
 * Fastino namespaces its models under `fastino/`. The public route id already
 * carries the single provider prefix (`fastino/glide`), so the upstream model
 * keeps that same shape instead of gaining a second provider segment.
 */
function fastinoUpstreamModel(model: string): string {
  const name = model.toLowerCase().startsWith('fastino/') ? model.slice('fastino/'.length) : model;
  return `fastino/${name.toLowerCase()}`;
}
