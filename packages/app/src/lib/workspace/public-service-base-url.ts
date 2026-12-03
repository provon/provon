export interface HostedPublicServiceRouting {
  workspaceRootHostname: string;
  workspaceHostnameSuffix: string;
  gatewayOrigin: string;
  mcpOrigin: string;
  otlpOrigin: string;
}

const hostedPublicServiceRouting: HostedPublicServiceRouting = {
  workspaceRootHostname: 'provon.dev',
  workspaceHostnameSuffix: '.provon.dev',
  gatewayOrigin: 'https://gateway.provon.dev',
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
