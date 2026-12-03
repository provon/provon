import { describe, expect, it } from 'vitest';
import { load } from './page';

const workspace = {
  organizations: [
    { id: 'org_1', slug: 'acme', name: 'Acme', kind: 'standard', role: 'OWNER' },
    { id: 'org_2', slug: 'beta', name: 'Beta', kind: 'standard', role: 'MEMBER' },
  ],
  projects: [
    {
      id: 'project_1',
      slug: 'one',
      organizationId: 'org_1',
      name: 'One',
      description: '',
      activatedAt: null,
      role: 'OWNER',
    },
    {
      id: 'project_2',
      slug: 'two',
      organizationId: 'org_2',
      name: 'Two',
      description: '',
      activatedAt: null,
      role: 'MEMBER',
    },
  ],
};

describe('organization home page', () => {
  it('projects the organization and only its own projects from the workspace', async () => {
    const data = await load({
      parent: async () => ({ workspace, organizationId: 'org_1', organizationSlug: 'acme' }),
    } as never);

    expect(data).toEqual({
      organizationName: 'Acme',
      organizationSlug: 'acme',
      projects: [workspace.projects[0]],
    });
  });

  it('returns an empty project list for an organization without projects', async () => {
    const data = await load({
      parent: async () => ({
        workspace: {
          ...workspace,
          organizations: [
            ...workspace.organizations,
            { id: 'org_3', slug: 'empty', name: 'Empty', kind: 'standard', role: 'OWNER' },
          ],
        },
        organizationId: 'org_3',
        organizationSlug: 'empty',
      }),
    } as never);

    expect(data).toEqual({
      organizationName: 'Empty',
      organizationSlug: 'empty',
      projects: [],
    });
  });
});
