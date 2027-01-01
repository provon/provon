import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./OrganizationModelsSection.svelte', import.meta.url), 'utf8');

describe('OrganizationModelsSection family count wiring', () => {
  it('maps available counts to the switch prop names', () => {
    // Svelte shorthand {chatAvailableCount} would pass a prop named
    // chatAvailableCount, which ProvidersInventoryPage does not declare.
    expect(source).toContain('chatModelCount={chatAvailableCount}');
    expect(source).toContain('decisionModelCount={decisionAvailableCount}');
    expect(source).not.toMatch(/(?:^|\s)\{chatAvailableCount\}/m);
    expect(source).not.toMatch(/(?:^|\s)\{decisionAvailableCount\}/m);
  });

  it('counts the same available options rendered by the models table', () => {
    expect(source).toContain('chatOptions.filter((option) => option.available !== false)');
    expect(source).toContain('decisionOptions.filter((option) => option.available !== false)');
  });
});

describe('OrganizationModelsSection organization scope', () => {
  it('loads with an organization client and switches family on organization settings routes', () => {
    expect(source).toContain('apiClient.withOrganization(organization.id)');
    expect(source).toContain('workspaceOrganizationRoutes.modelsDecision(organization.slug)');
    expect(source).toContain('workspaceOrganizationRoutes.models(organization.slug)');
    expect(source).toContain('loadProvidersInventoryData(client, organization, organization.slug)');
    expect(source).not.toContain('withProject');
    expect(source).not.toContain('/v1/projects/');
    expect(source).not.toContain('ProjectModelsSection');
  });

  it('offers Playground only for a project that belongs to the organization', () => {
    expect(source).toContain('$activeProject');
    expect(source).toContain('organizationId === organization.id');
    expect(source).toContain('{playgroundProjectSlug}');
    expect(source).toContain('playgroundProject ? openModel : undefined');
  });
});
