import { describe, expect, it } from 'vitest';
import { isApiOwnedPathname } from './paths.js';

describe('isApiOwnedPathname', () => {
  it.each([
    '/healthz',
    '/v1',
    '/v1/traces',
    '/gateway/v1',
    '/gateway/v1/chat/completions',
    '/mcp/v1',
    '/mcp/v1/messages',
    '/_workspace/session',
    '/auth/sign-in',
  ])('treats %s as API-owned', (pathname) => {
    expect(isApiOwnedPathname(pathname)).toBe(true);
  });

  it.each(['/', '/login', '/projects/work-agent', '/mcp', '/gateway'])(
    'leaves %s to the Workbench',
    (pathname) => {
      expect(isApiOwnedPathname(pathname)).toBe(false);
    },
  );
});
