import { describe, expect, it } from 'vitest';
import {
  apiKeyFacets,
  apiKeyRows,
  applyApiKeyFilters,
  clearPresetOwnedFacet,
  presetCounts,
  type ProjectApiKey,
} from './api-keys-console.view-model';

function key(overrides: Partial<ProjectApiKey> & Pick<ProjectApiKey, 'id'>): ProjectApiKey {
  return {
    id: overrides.id,
    organizationId: overrides.organizationId ?? 'org-1',
    projectId: overrides.projectId ?? 'project-1',
    capabilities: overrides.capabilities ?? ['workspace:read'],
    maskedSecretKey: overrides.maskedSecretKey ?? `sk_${overrides.id}`,
    name: overrides.name ?? null,
    createdByUserId: overrides.createdByUserId ?? 'user-1',
    createdBy:
      'createdBy' in overrides
        ? (overrides.createdBy ?? null)
        : { userId: 'user-1', email: 'owner@example.com', name: 'Owner' },
    createdAt: overrides.createdAt ?? 1,
    lastUsedAt: overrides.lastUsedAt ?? null,
    usagePolicies: overrides.usagePolicies ?? [],
  };
}

const enabledLimit = {
  policy: { enabled: true },
} as ProjectApiKey['usagePolicies'][number];

describe('API key console view model', () => {
  const rows = apiKeyRows([
    key({ id: 'unused', name: 'Unused key', createdAt: 10 }),
    key({
      id: 'guarded',
      name: 'Production',
      lastUsedAt: 20,
      usagePolicies: [enabledLimit],
      createdAt: 20,
    }),
    key({
      id: 'former',
      name: 'Legacy',
      createdByUserId: 'former-user',
      createdBy: null,
      lastUsedAt: 30,
      createdAt: 30,
    }),
  ]);

  it('sorts newest first and derives truthful usage and guardrail states', () => {
    expect(rows.map((row) => row.key)).toEqual(['former', 'guarded', 'unused']);
    expect(rows.find((row) => row.key === 'unused')?.usageState).toBe('never-used');
    expect(rows.find((row) => row.key === 'guarded')?.guardrailState).toBe('guarded');
    expect(rows.find((row) => row.key === 'former')?.createdBy).toBe('Former member');
  });

  it('combines search, preset and facet filters', () => {
    const result = applyApiKeyFilters(rows, {
      query: 'prod',
      preset: 'used',
      facetState: { createdBy: ['Owner'] },
    });
    expect(result.map((row) => row.key)).toEqual(['guarded']);
  });

  it('reports preset counts and facet counts from the same rows', () => {
    expect(presetCounts(rows)).toEqual({
      all: 3,
      used: 2,
      'never-used': 1,
      guarded: 1,
      unguarded: 2,
    });
    const facets = apiKeyFacets(rows, 'all');
    expect(facets.find((facet) => facet.id === 'createdBy')?.options).toEqual([
      { value: 'Owner', label: 'Owner', count: 2 },
      { value: 'Former member', label: 'Former member', count: 1 },
    ]);
  });

  it('clears the facet dimension owned by a newly selected preset', () => {
    expect(clearPresetOwnedFacet({ usage: ['used'], createdBy: ['Owner'] }, 'never-used')).toEqual({
      createdBy: ['Owner'],
    });
  });
});
