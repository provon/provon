import { describe, expect, it } from 'vitest';
import {
  resolveGatewayBaseUrl,
  resolveGuardApiBaseUrl,
  resolveMcpEndpoint,
  resolveOtlpBaseUrl,
  type HostedPublicServiceRouting,
} from './public-service-base-url';

const hostedRouting = {
  workspaceRootHostname: 'example.test',
  workspaceHostnameSuffix: '.example.test',
  gatewayOrigin: 'https://gateway.example.test',
  guardApiOrigin: 'https://api.example.test',
  mcpOrigin: 'https://mcp.example.test',
  otlpOrigin: 'https://otel.example.test',
} satisfies HostedPublicServiceRouting;

describe('public service base URLs', () => {
  it.each(['https://app.example.test', 'https://example.test'])(
    'uses dedicated hosted service domains for %s',
    (origin) => {
      const requestUrl = new URL('/projects/p/models', origin);

      expect(resolveGatewayBaseUrl(requestUrl, hostedRouting)).toBe(
        'https://gateway.example.test/v1',
      );
      expect(resolveGuardApiBaseUrl(requestUrl, hostedRouting)).toBe('https://api.example.test');
      expect(resolveMcpEndpoint(requestUrl, hostedRouting)).toBe('https://mcp.example.test/v1');
      expect(resolveOtlpBaseUrl(requestUrl, hostedRouting)).toBe('https://otel.example.test/v1');
    },
  );

  it.each(['http://127.0.0.1:3000', 'https://self-hosted.invalid'])(
    'keeps self-hosted services on the workspace origin for %s',
    (origin) => {
      const requestUrl = new URL('/projects/p/models', origin);

      expect(resolveGatewayBaseUrl(requestUrl, hostedRouting)).toBe(`${origin}/gateway/v1`);
      expect(resolveGuardApiBaseUrl(requestUrl, hostedRouting)).toBe(origin);
      expect(resolveMcpEndpoint(requestUrl, hostedRouting)).toBe(`${origin}/mcp/v1`);
      expect(resolveOtlpBaseUrl(requestUrl, hostedRouting)).toBe(`${origin}/v1`);
    },
  );
});
