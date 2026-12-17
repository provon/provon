export interface HostedPublicServiceRouting {
  workspaceRootHostname: string;
  workspaceHostnameSuffix: string;
  gatewayOrigin: string;
  guardApiOrigin: string;
  mcpOrigin: string;
  otlpOrigin: string;
}

const hostedPublicServiceRouting: HostedPublicServiceRouting = {
  workspaceRootHostname: 'provon.dev',
  workspaceHostnameSuffix: '.provon.dev',
  gatewayOrigin: 'https://gateway.provon.dev',
  guardApiOrigin: 'https://api.provon.dev',
  mcpOrigin: 'https://mcp.provon.dev',
  otlpOrigin: 'https://otel.provon.dev',
};

export function resolveGatewayBaseUrl(
  requestUrl: URL,
  routing: HostedPublicServiceRouting = hostedPublicServiceRouting,
): string {
  if (isHostedWorkspaceHost(requestUrl.hostname, routing)) {
    return `${routing.gatewayOrigin}/v1`;
  }
  return `${requestUrl.origin}/gateway/v1`;
}

/**
 * Base for the key-derived unified Evaluation API (`POST /v1/eval`). On a
 * single-origin self-hosted deployment the Workbench origin serves `/v1`; the
 * managed product exposes the dedicated API origin.
 */
export function resolveGuardApiBaseUrl(
  requestUrl: URL,
  routing: HostedPublicServiceRouting = hostedPublicServiceRouting,
): string {
  if (isHostedWorkspaceHost(requestUrl.hostname, routing)) {
    return routing.guardApiOrigin;
  }
  return requestUrl.origin;
}

export function resolveMcpEndpoint(
  requestUrl: URL,
  routing: HostedPublicServiceRouting = hostedPublicServiceRouting,
): string {
  if (isHostedWorkspaceHost(requestUrl.hostname, routing)) {
    return `${routing.mcpOrigin}/v1`;
  }
  return `${requestUrl.origin}/mcp/v1`;
}

export function resolveOtlpBaseUrl(
  requestUrl: URL,
  routing: HostedPublicServiceRouting = hostedPublicServiceRouting,
): string {
  if (isHostedWorkspaceHost(requestUrl.hostname, routing)) {
    return `${routing.otlpOrigin}/v1`;
  }
  return `${requestUrl.origin}/v1`;
}

function isHostedWorkspaceHost(hostname: string, routing: HostedPublicServiceRouting): boolean {
  return (
    hostname === routing.workspaceRootHostname || hostname.endsWith(routing.workspaceHostnameSuffix)
  );
}
