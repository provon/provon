import { gatewayEndpointForPath } from './endpoints.js';
import type { GatewayProviderEndpoint, GatewayProviderEndpointConfig } from './types.js';

export type GatewayConfiguredEndpointStatus = 'unsupported' | 'native' | 'bridged';

export function endpointConfigSupports(
  config: GatewayProviderEndpointConfig,
  endpoint: GatewayProviderEndpoint,
): boolean {
  return endpointConfigSupportStatus(config, endpoint) !== 'unsupported';
}

export function endpointConfigSupportStatus(
  config: GatewayProviderEndpointConfig,
  endpoint: GatewayProviderEndpoint,
): GatewayConfiguredEndpointStatus {
  const bridgeTarget = endpointConfigBridgeTarget(config, endpoint);
  if (bridgeTarget && endpointConfigSupportsNatively(config, bridgeTarget)) return 'bridged';
  return endpointConfigSupportsNatively(config, endpoint) ? 'native' : 'unsupported';
}

export function endpointConfigBridgeTarget(
  config: GatewayProviderEndpointConfig,
  endpoint: GatewayProviderEndpoint,
): GatewayProviderEndpoint | null {
  return config.endpointBridges?.[endpoint] ?? null;
}

export function endpointConfigSupportsNatively(
  config: GatewayProviderEndpointConfig,
  endpoint: GatewayProviderEndpoint,
): boolean {
  return config.mode === 'base-url'
    ? config.enabledEndpoints.includes(endpoint)
    : Boolean(config.endpointUrls[endpoint]);
}

export function assertValidEndpointBridges(config: GatewayProviderEndpointConfig): void {
  for (const [source, target] of Object.entries(config.endpointBridges ?? {})) {
    if (source !== 'responses' || target !== 'chat-completions') {
      throw new Error(
        `Unsupported Gateway endpoint bridge "${source}" -> "${String(target)}". ` +
          'Only "responses" -> "chat-completions" is supported.',
      );
    }
    if (endpointConfigSupportsNatively(config, source)) {
      throw new Error(`Gateway endpoint "${source}" cannot be both native and bridged`);
    }
    if (!endpointConfigSupportsNatively(config, target)) {
      throw new Error(`Gateway endpoint bridge "${source}" requires native endpoint "${target}"`);
    }
  }
}

export function resolveConfiguredEndpointUrl(input: {
  config: GatewayProviderEndpointConfig;
  requestPath: string;
  adapterPath: string;
  requestUrl: string;
}): string {
  const endpoint = gatewayEndpointForPath(input.requestPath);
  if (!endpoint) {
    throw new Error(`Unsupported Gateway endpoint path: ${input.requestPath}`);
  }
  if (!endpointConfigSupports(input.config, endpoint)) {
    throw new Error(`Gateway endpoint "${endpoint}" is not configured for this provider`);
  }
  const upstreamEndpoint = endpointConfigBridgeTarget(input.config, endpoint) ?? endpoint;

  const configured =
    input.config.mode === 'exact-url'
      ? input.config.endpointUrls[upstreamEndpoint]
      : `${input.config.baseUrl.replace(/\/+$/, '')}${input.adapterPath}`;
  if (!configured) {
    throw new Error(`Gateway upstream endpoint "${upstreamEndpoint}" does not have a URL`);
  }

  const target = new URL(configured);
  const source = new URL(input.requestUrl);
  for (const [key, value] of source.searchParams.entries()) {
    if (!target.searchParams.has(key)) target.searchParams.append(key, value);
  }
  return target.toString();
}

export function endpointConfigUrls(config: GatewayProviderEndpointConfig): readonly string[] {
  return config.mode === 'base-url'
    ? [config.baseUrl]
    : Object.values(config.endpointUrls).filter((url): url is string => Boolean(url));
}
