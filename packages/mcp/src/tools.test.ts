import { describe, expect, it } from 'vitest';
import {
  MAX_TOOL_NAME_LENGTH,
  normalizeToolName,
  qualifyToolName,
  splitQualifiedToolName,
  toolDeprecationNotice,
  toolIsInvocable,
  toolIsListable,
  toolOriginOf,
} from './tools.js';
import { HOSTED_TOOL_SERVER_ID } from './servers.js';

describe('mcp tools publish state', () => {
  it('hides draft and archived from discovery', () => {
    expect(toolIsListable('published')).toBe(true);
    expect(toolIsListable('deprecated')).toBe(true);
    expect(toolIsListable('draft')).toBe(false);
    expect(toolIsListable('archived')).toBe(false);
  });

  it('blocks invocation on draft and archived but allows deprecated with a notice', () => {
    expect(toolIsInvocable('published')).toBe(true);
    expect(toolIsInvocable('deprecated')).toBe(true);
    expect(toolIsInvocable('draft')).toBe(false);
    expect(toolIsInvocable('archived')).toBe(false);

    expect(toolDeprecationNotice('deprecated')).toMatch(/deprecated/i);
    expect(toolDeprecationNotice('published')).toBeNull();
  });

  it('separates hosted origin (serverId null) from federation', () => {
    expect(toolOriginOf(HOSTED_TOOL_SERVER_ID)).toBe('hosted');
    expect(toolOriginOf('mcp_srv_1')).toBe('federation');
  });

  it('normalizes openapi operation names into the mcp-safe charset', () => {
    expect(normalizeToolName('listUsers')).toBe('listusers');
    expect(normalizeToolName('GET /users/{id}')).toBe('get_users_id');
    expect(normalizeToolName('  weird__Name!! ')).toBe('weird_name');
    expect(normalizeToolName('!!!')).toBe('tool');
    expect(normalizeToolName('a'.repeat(300)).length).toBe(MAX_TOOL_NAME_LENGTH);
  });
});

describe('qualified tool naming', () => {
  it('round-trips server-prefixed tool names', () => {
    const qualified = qualifyToolName('srv_1', 'listusers');
    expect(qualified).toBe('srv_1-listusers');
    expect(splitQualifiedToolName(qualified)).toEqual({ serverId: 'srv_1', toolName: 'listusers' });
  });
  it('rejects malformed bare names', () => {
    expect(splitQualifiedToolName('no-sep')).not.toBeNull(); // one separator present
    expect(splitQualifiedToolName('nohyphen')).toBeNull();
    expect(splitQualifiedToolName('-leading')).toBeNull();
  });
});
