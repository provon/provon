import { describe, expect, it } from 'vitest';
import { classifyMcpDiscoveryError } from './discovery.js';

describe('MCP discovery error classification', () => {
  it('treats an explicit 401 as unauthorized', () => {
    expect(classifyMcpDiscoveryError(Object.assign(new Error('nope'), { status: 401 }))).toBe(
      'unauthorized',
    );
  });

  it('treats an explicit 403 as forbidden', () => {
    expect(classifyMcpDiscoveryError(Object.assign(new Error('nope'), { status: 403 }))).toBe(
      'forbidden',
    );
  });

  it('treats network/timeout/other HTTP failures as network_error', () => {
    expect(classifyMcpDiscoveryError(new Error('fetch failed'))).toBe('network_error');
    expect(classifyMcpDiscoveryError(Object.assign(new Error('boom'), { status: 500 }))).toBe(
      'network_error',
    );
    expect(classifyMcpDiscoveryError(Object.assign(new Error('boom'), { status: 404 }))).toBe(
      'network_error',
    );
  });
});
