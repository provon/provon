import { arrayBufferForBody } from '../http/body.js';
import type { GatewayParsedRequest } from '../request/parse.js';
import type {
  GatewayProviderTranslator,
  GatewayProviderDriver,
  GatewayProviderManifest,
} from './types.js';
import type { GatewayAttempt, GatewayPreparedRequest } from '../attempt/types.js';
import { applyGatewayProviderAuth } from './auth.js';
import { resolveConfiguredEndpointUrl } from './endpoint-config.js';
import { defaultGatewayProviderRegistry, type GatewayProviderRegistry } from './registry.js';

/** Everything one attempt's translator needs to build its upstream request. */
export interface GatewayProviderTranslationInput {
  attempt: GatewayAttempt;
  requestUrl: string;
  incomingHeaders: Headers;
  bodyText: string;
  bodyBytes?: Uint8Array;
  parsedRequest?: GatewayParsedRequest;
}

/**
 * Request and response translation resolved for a single attempt. `prepare`
 * builds the upstream request; `mapResponse` folds the upstream response back
 * into the gateway's OpenAI-shaped response.
 */
export interface GatewayProviderTranslation {
  prepare(input: GatewayProviderTranslationInput): GatewayPreparedRequest;
  mapResponse(response: Response, attempt: GatewayAttempt): Promise<Response>;
}

export function providerTranslationForAttempt(
  attempt: GatewayAttempt,
  registry: GatewayProviderRegistry = defaultGatewayProviderRegistry,
): GatewayProviderTranslation {
  const driverId = attempt.upstream.driverId ?? attempt.provider;
  const driver = registry.driver(driverId);
  if (!driver) {
    throw new GatewayProviderDriverNotRegisteredError(driverId);
  }
  return translationForDriver(driver);
}

export class GatewayProviderDriverNotRegisteredError extends Error {
  readonly code = 'GATEWAY_PROVIDER_DRIVER_NOT_REGISTERED';

  constructor(readonly provider: string) {
    super(
      `Gateway provider "${provider}" is not registered. Use "openai-compatible" for custom OpenAI-compatible endpoints or register a provider driver.`,
    );
    this.name = 'GatewayProviderDriverNotRegisteredError';
  }
}

function translationForDriver(driver: GatewayProviderDriver): GatewayProviderTranslation {
  const translator: GatewayProviderTranslator = driver.adapter;
  return {
    prepare(input) {
      const translatorInput = {
        attempt: input.attempt,
        bodyText: input.bodyText,
        ...(input.bodyBytes ? { bodyBytes: input.bodyBytes } : {}),
        ...(input.parsedRequest ? { body: input.parsedRequest.body } : {}),
        headers: input.incomingHeaders,
      };
      const path = translator.path(translatorInput);
      const bodyText = translator.body(translatorInput);
      const body =
        translator.bodyInit?.(translatorInput) ??
        (input.bodyBytes && bodyText === input.bodyText
          ? arrayBufferForBody(input.bodyBytes)
          : undefined);
      const url = upstreamUrl(input.attempt, driver.manifest, path, input.requestUrl);
      const auth = applyGatewayProviderAuth({
        url,
        headers: upstreamHeaders(input.incomingHeaders),
        authScheme: input.attempt.upstream.authScheme ?? driver.manifest.authScheme,
        apiKey: input.attempt.upstream.apiKey,
      });
      for (const [key, value] of Object.entries(input.attempt.upstream.headers ?? {})) {
        auth.headers.set(key, value);
      }
      return {
        url: auth.url,
        headers: auth.headers,
        bodyText,
        ...(body ? { body } : {}),
        responseShape: translator.responseShape(input.attempt),
      };
    },
    mapResponse(response, attempt) {
      return translator.mapResponse(response, attempt);
    },
  };
}

function upstreamHeaders(incoming: Headers): Headers {
  const headers = new Headers();
  for (const [key, value] of incoming.entries()) {
    const lower = key.toLowerCase();
    if (
      lower === 'host' ||
      lower === 'authorization' ||
      lower === 'content-length' ||
      lower === 'cookie' ||
      lower === 'x-api-key' ||
      lower.startsWith('x-provon-') ||
      // Provon's observability headers describe this Gateway request; the
      // provider has no use for the conversation or trace correlation ids.
      lower.startsWith('x-otel-')
    ) {
      continue;
    }
    headers.set(key, value);
  }
  return headers;
}

function upstreamUrl(
  attempt: GatewayAttempt,
  manifest: GatewayProviderManifest,
  path: string,
  requestUrl: string,
): string {
  if (attempt.upstream.endpointConfig) {
    return resolveConfiguredEndpointUrl({
      config: attempt.upstream.endpointConfig,
      requestPath: attempt.path,
      adapterPath: path,
      requestUrl,
    });
  }
  const base = (attempt.upstream.baseUrl ?? manifest.defaultBaseUrl ?? '').replace(/\/$/, '');
  const source = new URL(requestUrl);
  const target = new URL(`${base}${path}`);
  for (const [key, value] of source.searchParams.entries()) {
    if (!target.searchParams.has(key)) target.searchParams.append(key, value);
  }
  return target.toString();
}
