import { configuredBrowserApiOrigin } from '$lib/api/origin';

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
 * Base for key-derived guard decisions (`POST /v1/guard`). A host that bakes a
 * browser API origin at build time is the source of truth (managed, demo and
 * split-origin deployments all configure it); otherwise a single-origin
 * self-hosted Workbench serves `/v1` on its own origin.
 */
export function resolveGuardApiBaseUrl(
  requestUrl: URL,
  routing: HostedPublicServiceRouting = hostedPublicServiceRouting,
): string {
  const configured = configuredBrowserApiOrigin();
  if (configured) return configured;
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
