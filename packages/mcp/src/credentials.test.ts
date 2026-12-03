import { describe, expect, it } from 'vitest';
import {
  isMcpAuthStatus,
  isMcpCredentialAuthMethod,
  isMcpCredentialRole,
  isMcpServerCredentialKind,
  mcpAuthStatusIsCallable,
  mcpCredentialAuthHeader,
} from './credentials.js';

describe('mcp credential whitelists', () => {
  it('recognizes only the finite auth methods, kinds, and roles', () => {
    expect(isMcpCredentialAuthMethod('authorization_bearer')).toBe(true);
    expect(isMcpCredentialAuthMethod('x_api_key')).toBe(true);
    expect(isMcpCredentialAuthMethod('cookie')).toBe(false);
    expect(isMcpCredentialAuthMethod('')).toBe(false);

    expect(isMcpServerCredentialKind('static_secret')).toBe(true);
    expect(isMcpServerCredentialKind('oauth2')).toBe(true);
    expect(isMcpServerCredentialKind('basic')).toBe(false);

    expect(isMcpCredentialRole('primary')).toBe(true);
    expect(isMcpCredentialRole('backup')).toBe(true);
    expect(isMcpCredentialRole('standby')).toBe(false);
  });

  it('projects bearer and api-key methods onto concrete headers', () => {
    expect(mcpCredentialAuthHeader('authorization_bearer', 'tok-123')).toEqual({
      name: 'Authorization',
      value: 'Bearer tok-123',
    });
    expect(mcpCredentialAuthHeader('x_api_key', 'k-123')).toEqual({
      name: 'X-Api-Key',
      value: 'k-123',
    });
  });
});

describe('McpAuthStatus persisted axis', () => {
  it('accepts exactly the five persisted postures and rejects legacy composites', () => {
    for (const status of ['not_required', 'missing', 'active', 'invalid', 'revoked'] as const) {
      expect(isMcpAuthStatus(status)).toBe(true);
    }
    // The old composite states are gone for good.
    for (const legacy of ['no_primary', 'primary_paused', 'ready', 'paused']) {
      expect(isMcpAuthStatus(legacy)).toBe(false);
    }
  });

  it('treats only not_required and active as callable', () => {
    expect(mcpAuthStatusIsCallable('not_required')).toBe(true);
    expect(mcpAuthStatusIsCallable('active')).toBe(true);
    expect(mcpAuthStatusIsCallable('missing')).toBe(false);
    expect(mcpAuthStatusIsCallable('invalid')).toBe(false);
    expect(mcpAuthStatusIsCallable('revoked')).toBe(false);
  });
});
