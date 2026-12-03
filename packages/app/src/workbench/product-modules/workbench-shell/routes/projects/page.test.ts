import { describe, expect, it, vi } from 'vitest';

vi.mock('$workbench/host', () => ({
  workbenchHostCapabilities: { authentication: true },
}));

import { load } from './page';

function event(session: unknown, workspace: unknown): Parameters<typeof load>[0] {
  return {
    parent: async () => ({ session, workspace }),
    url: new URL('https://provon.test/projects'),
  } as unknown as Parameters<typeof load>[0];
}

const session = {
  user: {
    id: 'user-1',
    email: 'user@example.com',
    organizations: [
      {
        id: 'org-1',
        slug: 'organization',
        projects: [{ id: 'project-1', slug: 'bw01-project', name: 'BW01', activatedAt: null }],
      },
    ],
  },
};

describe('projects collection page', () => {
  it('uses the workspace entry redirect for a signed-in user', async () => {
    await expect(
      load(
        event(session, {
          organizations: [{ id: 'org-1', slug: 'organization', name: 'Organization' }],
          projects: [
            {
              id: 'project-1',
              slug: 'bw01-project',
              organizationId: 'org-1',
              name: 'BW01',
              description: '',
              activatedAt: null,
            },
          ],
        }),
      ),
    ).rejects.toMatchObject({ status: 303, location: '/projects/bw01-project/dashboard' });
  });

  it('sends a signed-in user without projects to onboarding', async () => {
    await expect(
      load(
        event({ user: { id: 'user-1', organizations: [] } }, { organizations: [], projects: [] }),
      ),
    ).rejects.toMatchObject({ status: 303, location: '/onboarding' });
  });

  it('sends an anonymous visitor to sign-in', async () => {
    await expect(load(event(null, null))).rejects.toMatchObject({
      status: 303,
      location: '/login?callbackUrl=%2Fprojects',
    });
  });
});
