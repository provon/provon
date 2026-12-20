import { describe, expect, it } from 'vitest';
import {
  actorHasApiKeyCapability,
  ALL_API_KEY_CAPABILITIES,
  DEFAULT_PROJECT_API_KEY_CAPABILITIES,
  isApiKeyCapability,
} from './api-key-capabilities.js';

describe('MCP API key capabilities', () => {
  it('registers mcp:invoke and mcp:manage in the vocabulary', () => {
    expect(ALL_API_KEY_CAPABILITIES).toContain('mcp:invoke');
    expect(ALL_API_KEY_CAPABILITIES).toContain('mcp:manage');
    expect(isApiKeyCapability('mcp:invoke')).toBe(true);
    expect(isApiKeyCapability('mcp:manage')).toBe(true);
  });

  it('registers the unified rules capabilities in the vocabulary', () => {
    expect(ALL_API_KEY_CAPABILITIES).toContain('rules:read');
    expect(ALL_API_KEY_CAPABILITIES).toContain('rules:write');
    expect(isApiKeyCapability('rules:read')).toBe(true);
    expect(isApiKeyCapability('rules:write')).toBe(true);
  });

  it('registers the guard invocation capability in the vocabulary', () => {
    expect(ALL_API_KEY_CAPABILITIES).toContain('guard:invoke');
    expect(isApiKeyCapability('guard:invoke')).toBe(true);
    expect(isApiKeyCapability('guardrails:evaluate')).toBe(false);
  });

  it('grants memory:read and memory:write to default project keys (file sync)', () => {
    expect(DEFAULT_PROJECT_API_KEY_CAPABILITIES).toContain('memory:read');
    expect(DEFAULT_PROJECT_API_KEY_CAPABILITIES).toContain('memory:write');
  });

  it('grants guard:invoke but not diagnostics:write to default project keys', () => {
    expect(DEFAULT_PROJECT_API_KEY_CAPABILITIES).toContain('guard:invoke');
    expect(DEFAULT_PROJECT_API_KEY_CAPABILITIES).not.toContain('diagnostics:write');
  });

  it('grants rules:read but not rules:write to default project keys', () => {
    expect(DEFAULT_PROJECT_API_KEY_CAPABILITIES).toContain('rules:read');
    expect(DEFAULT_PROJECT_API_KEY_CAPABILITIES).not.toContain('rules:write');
  });

  it('does not grant MCP capabilities by default (default-deny)', () => {
    expect(DEFAULT_PROJECT_API_KEY_CAPABILITIES).not.toContain('mcp:invoke');
    expect(DEFAULT_PROJECT_API_KEY_CAPABILITIES).not.toContain('mcp:manage');
  });

  it('interprets the capability only for api_key actors', () => {
    const key = { type: 'api_key', apiKeyCapabilities: ['mcp:invoke'] };
    expect(actorHasApiKeyCapability(key, 'mcp:invoke')).toBe(true);
    expect(actorHasApiKeyCapability(key, 'mcp:manage')).toBe(false);

    const user = { type: 'user', apiKeyCapabilities: ['mcp:invoke', 'mcp:manage'] };
    expect(actorHasApiKeyCapability(user, 'mcp:invoke')).toBe(false);
  });
});
