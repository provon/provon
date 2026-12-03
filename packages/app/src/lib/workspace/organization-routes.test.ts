import { describe, expect, it } from 'vitest';
import { workspaceOrganizationRoutes } from './organization-routes';

describe('workspace organization routes', () => {
  it('places the organization identity at the organization home', () => {
    expect(workspaceOrganizationRoutes.home('org:default')).toBe('/organizations/org%3Adefault');
  });
});
