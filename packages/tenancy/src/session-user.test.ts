import { describe, expect, it } from 'vitest';
import {
  findOrganizationRole,
  findProjectAccess,
  findProjectRole,
  firstProjectAccess,
  type OrganizationSummary,
} from './session-user.js';

const organizations: OrganizationSummary[] = [
  {
    id: 'org-1',
    slug: 'provon',
    name: 'Provon',
    kind: 'standard',
    role: 'OWNER',
    projects: [
      {
        id: 'project-1',
        slug: 'core',
        name: 'Core',
        role: 'ADMIN',
        activatedAt: null,
      },
    ],
  },
];

describe('session user access projections', () => {
  it('resolves organization and project access from one access projection', () => {
    expect(findOrganizationRole(organizations, 'org-1')).toBe('OWNER');
    expect(findProjectRole(organizations, 'project-1')).toBe('ADMIN');
    expect(findProjectAccess(organizations, 'project-1')).toEqual({
      organization: organizations[0],
      project: organizations[0]!.projects[0],
    });
    expect(firstProjectAccess(organizations)).toEqual({
      organization: organizations[0],
      project: organizations[0]!.projects[0],
    });
  });

  it('does not synthesize access for unknown ids', () => {
    expect(findOrganizationRole(organizations, 'missing')).toBeNull();
    expect(findProjectRole(organizations, 'missing')).toBeNull();
    expect(findProjectAccess(organizations, 'missing')).toBeNull();
  });
});
