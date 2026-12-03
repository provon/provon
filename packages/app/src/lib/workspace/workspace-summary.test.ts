import { describe, expect, it } from 'vitest';
import type { SessionUser } from '@provon/api/workbench/api-types';
import { workspaceSummaryFromSession } from './workspace-summary';

describe('workspaceSummaryFromSession', () => {
  it('projects session organizations into the workspace shell model', () => {
    const user: SessionUser = {
      id: 'user_1',
      email: 'user@example.com',
      canCreateOrganizations: true,
      organizations: [
        {
          id: 'org_1',
          slug: 'acme',
          name: 'Acme',
          kind: 'standard',
          role: 'OWNER',
          projects: [
            {
              id: 'pro1',
              slug: 'production',
              name: 'Production',
              role: 'ADMIN',
              activatedAt: 123,
            },
          ],
        },
      ],
    };

    expect(workspaceSummaryFromSession(user)).toEqual({
      organizations: [
        {
          id: 'org_1',
          slug: 'acme',
          name: 'Acme',
          kind: 'standard',
          role: 'OWNER',
        },
      ],
      projects: [
        {
          id: 'pro1',
          slug: 'production',
          organizationId: 'org_1',
          name: 'Production',
          description: '',
          activatedAt: 123,
          role: 'ADMIN',
        },
      ],
    });
  });
});
