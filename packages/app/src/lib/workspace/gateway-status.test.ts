import { describe, expect, it } from 'vitest';
import { deriveGatewayStatus } from './gateway-status';

const baseUrl = 'http://localhost:3000/gateway/v1';

describe('deriveGatewayStatus', () => {
  it('reports setup when there are no settings', () => {
    const status = deriveGatewayStatus(null, baseUrl);
    expect(status).toEqual({ level: 'setup', providerCount: 0, baseUrl });
  });

  it('reports setup when enabled but no providers are configured', () => {
    const status = deriveGatewayStatus(
      { enabled: true, configuredProviders: [], lastError: null },
      baseUrl,
    );
    expect(status.level).toBe('setup');
    expect(status.providerCount).toBe(0);
  });

  it('reports live when enabled with providers and no error', () => {
    const status = deriveGatewayStatus(
      { enabled: true, configuredProviders: ['openai', 'anthropic'], lastError: null },
      baseUrl,
    );
    expect(status.level).toBe('live');
    expect(status.providerCount).toBe(2);
  });

  it('reports paused when disabled even with providers configured', () => {
    const status = deriveGatewayStatus(
      { enabled: false, configuredProviders: ['openai'], lastError: null },
      baseUrl,
    );
    expect(status.level).toBe('paused');
  });

  it('reports attention when enabled with a last error', () => {
    const status = deriveGatewayStatus(
      { enabled: true, configuredProviders: ['openai'], lastError: 'upstream 401' },
      baseUrl,
    );
    expect(status.level).toBe('attention');
  });

  it('prioritises paused over an existing error', () => {
    const status = deriveGatewayStatus(
      { enabled: false, configuredProviders: ['openai'], lastError: 'upstream 401' },
      baseUrl,
    );
    expect(status.level).toBe('paused');
  });
});
