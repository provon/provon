import { describe, expect, it } from 'vitest';
import {
  requirePageOrganization,
  requirePageProject,
  type WorkbenchPageData,
} from './route-context';

describe('organization route context', () => {
  it('uses the route segment instead of an organization query parameter', () => {
    const context = requirePageOrganization(
      workbenchData(),
      new URL('https://provon.test/settings/organizations/acme/general?organizationId=org_2'),
      'acme',
    );

    expect(context.organizationId).toBe('org_1');
  });

  it('redirects internal database ids to the normalized project slug URL', () => {
    let thrown: unknown;
    try {
      requirePageProject(
        workbenchData(),
        new URL('https://provon.test/projects/pro1/traces?range=1h#span'),
        'pro1',
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toMatchObject({
      status: 303,
      location: '/projects/production/traces?range=1h#span',
    });
  });

  it('keeps the immutable id in normalized slug route context', () => {
    const context = requirePageProject(
      workbenchData(),
      new URL('https://provon.test/projects/production/traces'),
      'production',
    );

    expect(context).toMatchObject({ projectId: 'pro1', projectSlug: 'production' });
  });

  it('rejects an organization outside the current session', () => {
    let thrown: unknown;
    try {
      requirePageOrganization(
        workbenchData(),
        new URL('https://provon.test/settings/organizations/org_unknown/general'),
        'org_unknown',
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toMatchObject({
      status: 404,
      body: { message: 'Organization not found' },
    });
  });
});

function workbenchData(): WorkbenchPageData {
  return {
    session: {
      user: {
        id: 'user_1',
        organizations: [
          {
            id: 'org_1',
            slug: 'acme',
            kind: 'standard',
            projects: [{ id: 'pro1', slug: 'production' }],
          },
          { id: 'org_2', slug: 'other', kind: 'standard', projects: [] },
        ],
      },
    },
    workspace: {
      organizations: [],
      projects: [
        {
          id: 'pro1',
          slug: 'production',
          organizationId: 'org_1',
        },
      ],
    },
  } as unknown as WorkbenchPageData;
}
