import { assertAllowedGatewayOutboundUrl } from '@provon/gateway/providers/base-url-policy';
import { classifyProviderError } from '@provon/gateway/attempt/error-classification';
import { providerTranslationForAttempt } from '@provon/gateway/providers/translator';
import {
  defaultGatewayProviderRegistry,
  type GatewayProviderRegistry,
} from '@provon/gateway/providers/registry';
import type { GatewayAttempt } from '@provon/gateway/attempt/types';
import type {
  GatewayProviderAuthScheme,
  GatewayProviderEndpointConfig,
} from '@provon/gateway/providers/types';

export interface TestGatewayProviderConnectionInput {
  providerId: string;
  driverId: string;
  endpointConfig: GatewayProviderEndpointConfig;
  authScheme: GatewayProviderAuthScheme;
  apiKey?: string;
  model: string;
  fetchImpl?: typeof fetch;
  providerRegistry?: GatewayProviderRegistry;
  baseUrlPolicy?: Parameters<typeof assertAllowedGatewayOutboundUrl>[2];
}

export interface GatewayProviderConnectionTestResult {
  ok: boolean;
  status: number;
  endpoint: {
    origin: string;
    pathname: string;
  };
  durationMs: number;
  error: string | null;
  errorCategory: string | null;
}

export async function testGatewayProviderConnection(
  input: TestGatewayProviderConnectionInput,
): Promise<GatewayProviderConnectionTestResult> {
  const registry = input.providerRegistry ?? defaultGatewayProviderRegistry;
  const systemOne = input.driverId === 'systemone';
  const bodyText = JSON.stringify(
    systemOne
      ? {
          model: input.model,
          state: 'Provon provider connection test.',
          questions: { ok: { type: 'noul', instructions: 'Is this a connection test?' } },
        }
      : {
          model: input.model,
          messages: [{ role: 'user', content: 'Reply with OK.' }],
          max_tokens: 1,
        },
  );
  const attempt: GatewayAttempt = {
    index: 0,
    source: `${input.providerId}/${input.driverId}/connection-test`,
    authType: 'byok',
    provider: input.providerId,
    upstream: {
      provider: input.providerId,
      driverId: input.driverId,
      apiKey: input.apiKey ?? '',
      authType: 'byok',
      endpointConfig: input.endpointConfig,
      authScheme: input.authScheme,
    },
    requestedModel: input.model,
    gatewayModel: input.model,
    upstreamModel: input.model,
    path: systemOne ? '/decisions' : '/chat/completions',
    priority: 0,
    circuitKey: `connection-test:${input.providerId}`,
  };
  const prepared = providerTranslationForAttempt(attempt, registry).prepare({
    attempt,
    requestUrl: `https://gateway.provon.invalid/v1${systemOne ? '/decisions' : '/chat/completions'}`,
    incomingHeaders: new Headers({ 'content-type': 'application/json' }),
    bodyText,
  });
  await assertAllowedGatewayOutboundUrl(attempt, prepared.url, {
    ...(input.baseUrlPolicy ?? {}),
    providerRegistry: registry,
  });

  const startedAt = Date.now();
  const response = await (input.fetchImpl ?? fetch)(prepared.url, {
    method: 'POST',
    headers: prepared.headers,
    body: prepared.body ?? prepared.bodyText,
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  });
  const url = new URL(prepared.url);
  const error = response.ok ? null : (await response.text().catch(() => '')).slice(0, 500) || null;
  const classification = error
    ? classifyProviderError({
        provider: input.providerId,
        status: response.status,
        bodyText: error,
        headers: response.headers,
      })
    : null;
  if (response.ok) await response.body?.cancel().catch(() => undefined);
  return {
    ok: response.ok,
    status: response.status,
    endpoint: { origin: url.origin, pathname: url.pathname },
    durationMs: Date.now() - startedAt,
    error,
    errorCategory: classification?.category ?? null,
  };
}
