import { describe, expect, it } from 'vitest';
import {
  resolveRequestWorkspaceSession,
  withRequestWorkspaceSession,
} from './request-workspace-session.js';

describe('request workspace session', () => {
  it('attaches a verified user only to the exact in-process Request', () => {
    const request = new Request('https://provon.test/v1/projects/project_1');
    const user = {
      id: 'user_1',
      email: 'user@example.com',
      canCreateOrganizations: true,
      organizations: [],
    };

    expect(withRequestWorkspaceSession(request, user)).toBe(request);
    expect(resolveRequestWorkspaceSession(request)).toBe(user);
    expect(resolveRequestWorkspaceSession(new Request(request))).toBeNull();
  });
});
