import { describe, expect, it } from 'vitest';
import type { RequestContext } from '@provon/auth/request-context';
import { mcpCallerFromRequestContext } from './mcp-caller.js';

function context(actor: RequestContext['actor']): RequestContext {
  return { organizationId: 'org_1', projectId: 'project_1', actor };
}

describe('Playground MCP caller mapping', () => {
  it('preserves the authenticated user identity', () => {
    expect(
      mcpCallerFromRequestContext(
        context({
          type: 'user',
          userId: 'user_1',
          workspace: { canCreateOrganizations: false, organizations: [] },
        }),
      ),
    ).toEqual({
      organizationId: 'org_1',
      projectId: 'project_1',
      principal: { kind: 'user', ref: 'user_1' },
    });
  });

  it('rejects system actors', () => {
    expect(mcpCallerFromRequestContext(context({ type: 'system' }))).toBeNull();
  });
});
