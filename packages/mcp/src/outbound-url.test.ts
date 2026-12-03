import { describe, expect, it } from 'vitest';
import { assertAllowedMcpOutboundUrl, McpUpstreamHostnameResolutionError } from './outbound-url.js';

describe('assertAllowedMcpOutboundUrl', () => {
  it('accepts public HTTP endpoints', async () => {
    await expect(
      assertAllowedMcpOutboundUrl('https://mcp.example.test/v1'),
    ).resolves.toBeUndefined();
  });

  it('rejects non-HTTP schemes and URL credentials', async () => {
    await expect(assertAllowedMcpOutboundUrl('file:///etc/passwd')).rejects.toThrow(
      /http or https/,
    );
    await expect(assertAllowedMcpOutboundUrl('https://user:pass@example.test')).rejects.toThrow(
      /credentials/,
    );
  });

  it('rejects private, loopback, link-local and metadata targets', async () => {
    for (const value of [
      'http://127.0.0.1',
      'http://10.0.0.1',
      'http://169.254.169.254/latest/meta-data',
      'http://192.0.2.1',
      'http://[::1]',
      'http://[::ffff:7f00:1]',
      'http://[fd00:ec2::254]',
      'http://[2001:db8::1]',
      'https://metadata.google.internal',
    ]) {
      await expect(assertAllowedMcpOutboundUrl(value)).rejects.toThrow(/public/);
    }
  });

  it('wraps resolver failures in a typed, user-safe error', async () => {
    const cause = Object.assign(new Error('getaddrinfo ENOTFOUND secret.example.test'), {
      code: 'ENOTFOUND',
    });
    const failure = assertAllowedMcpOutboundUrl('https://mcp.example.test', {
      resolveHostname: async () => {
        throw cause;
      },
    });

    await expect(failure).rejects.toBeInstanceOf(McpUpstreamHostnameResolutionError);
    await expect(failure).rejects.toThrow(
      'Could not resolve the upstream hostname. Check the server URL and DNS configuration.',
    );
  });

  it('treats an empty DNS answer as a typed hostname resolution failure', async () => {
    await expect(
      assertAllowedMcpOutboundUrl('https://mcp.example.test', {
        resolveHostname: async () => [],
      }),
    ).rejects.toBeInstanceOf(McpUpstreamHostnameResolutionError);
  });

  it('rejects hostnames resolving to any private address', async () => {
    await expect(
      assertAllowedMcpOutboundUrl('https://mcp.example.test', {
        resolveHostname: async () => ['203.0.113.10', '192.168.1.2'],
      }),
    ).rejects.toThrow(/resolve only to public/);
  });

  it('allows loopback only for explicit test fixtures', async () => {
    await expect(
      assertAllowedMcpOutboundUrl('http://127.0.0.1:3000', { allowLoopback: true }),
    ).resolves.toBeUndefined();
  });
});
