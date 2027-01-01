import type { ProjectApiKeyView } from '@provon/api/workbench/api-types';
import type { ColumnSpec, FacetSpec, FacetState } from '$lib/components/data-views/types';
import { buildOptions, searchableText } from '$lib/components/data-views/filter-model';

export type ProjectApiKey = ProjectApiKeyView;

export type ApiKeyPresetId = 'all' | 'used' | 'never-used' | 'guarded' | 'unguarded';

export type ApiKeyConsoleRow = {
  key: string;
  apiKey: ProjectApiKey;
  name: string;
  prefix: string;
  createdBy: string;
  createdAt: number;
  lastUsedAt: number | null;
  usageState: 'used' | 'never-used';
  guardrailState: 'guarded' | 'unguarded';
  activeLimitCount: number;
  totalLimitCount: number;
  searchText: string;
};

export const apiKeyColumns: ColumnSpec<ApiKeyConsoleRow>[] = [
  { id: 'name', label: 'Key', defaultVisible: true, size: 260 },
  { id: 'limits', label: 'Limits', defaultVisible: true, size: 300 },
  { id: 'createdBy', label: 'Created by', defaultVisible: true, size: 180 },
  { id: 'lastUsedAt', label: 'Last used', defaultVisible: true, size: 160 },
  { id: 'createdAt', label: 'Created', defaultVisible: true, size: 160 },
];

export function defaultVisibleApiKeyColumns(): string[] {
  return apiKeyColumns.filter((column) => column.defaultVisible).map((column) => column.id);
}

export function apiKeyRows(apiKeys: readonly ProjectApiKey[]): ApiKeyConsoleRow[] {
  return [...apiKeys]
    .sort((left, right) => right.createdAt - left.createdAt)
    .map((apiKey) => {
      const name = apiKey.name?.trim() || 'Untitled key';
      const createdBy = createdByLabel(apiKey);
      const activeLimitCount = apiKey.usagePolicies.filter((entry) => entry.policy.enabled).length;
      return {
        key: apiKey.id,
        apiKey,
        name,
        prefix: apiKey.maskedSecretKey,
        createdBy,
        createdAt: apiKey.createdAt,
        lastUsedAt: apiKey.lastUsedAt,
        usageState: apiKey.lastUsedAt === null ? 'never-used' : 'used',
        guardrailState: activeLimitCount > 0 ? 'guarded' : 'unguarded',
        activeLimitCount,
        totalLimitCount: apiKey.usagePolicies.length,
        searchText: searchableText([
          name,
          apiKey.maskedSecretKey,
          createdBy,
          apiKey.createdBy?.email,
          apiKey.scope === 'org' ? 'organization' : 'project',
        ]),
      };
    });
}

export type ApiKeyFacet = FacetSpec<ApiKeyConsoleRow> & { lockedReason?: string | null };

export function apiKeyFacets(
  rows: readonly ApiKeyConsoleRow[],
  preset: ApiKeyPresetId,
): ApiKeyFacet[] {
  return [
    {
      id: 'usage',
      title: 'Usage',
      options: [
        {
          value: 'used',
          label: 'Used',
          count: rows.filter((row) => row.usageState === 'used').length,
        },
        {
          value: 'never-used',
          label: 'Never used',
          count: rows.filter((row) => row.usageState === 'never-used').length,
        },
      ],
      lockedReason:
        preset === 'used'
          ? 'The Used view owns this filter.'
          : preset === 'never-used'
            ? 'The Never used view owns this filter.'
            : null,
      match: (row, selected) => selected.includes(row.usageState),
    },
    {
      id: 'guardrails',
      title: 'Guardrails',
      options: [
        {
          value: 'guarded',
          label: 'Active limits',
          count: rows.filter((row) => row.guardrailState === 'guarded').length,
        },
        {
          value: 'unguarded',
          label: 'No active limits',
          count: rows.filter((row) => row.guardrailState === 'unguarded').length,
        },
      ],
      lockedReason:
        preset === 'guarded'
          ? 'The Guarded view owns this filter.'
          : preset === 'unguarded'
            ? 'The Unguarded view owns this filter.'
            : null,
      match: (row, selected) => selected.includes(row.guardrailState),
    },
    {
      id: 'createdBy',
      title: 'Created by',
      options: buildOptions(rows.map((row) => row.createdBy)),
      match: (row, selected) => selected.includes(row.createdBy),
    },
  ];
}

export function applyApiKeyFilters(
  rows: readonly ApiKeyConsoleRow[],
  options: { query: string; preset: ApiKeyPresetId; facetState: FacetState },
): ApiKeyConsoleRow[] {
  const query = options.query.trim().toLocaleLowerCase();
  return rows.filter((row) => {
    if (query && !row.searchText.includes(query)) return false;
    if (!matchesPreset(row, options.preset)) return false;
    const usage = options.facetState.usage ?? [];
    if (usage.length > 0 && !usage.includes(row.usageState)) return false;
    const guardrails = options.facetState.guardrails ?? [];
    if (guardrails.length > 0 && !guardrails.includes(row.guardrailState)) return false;
    const creators = options.facetState.createdBy ?? [];
    return creators.length === 0 || creators.includes(row.createdBy);
  });
}

export function presetCounts(rows: readonly ApiKeyConsoleRow[]): Record<ApiKeyPresetId, number> {
  return {
    all: rows.length,
    used: rows.filter((row) => row.usageState === 'used').length,
    'never-used': rows.filter((row) => row.usageState === 'never-used').length,
    guarded: rows.filter((row) => row.guardrailState === 'guarded').length,
    unguarded: rows.filter((row) => row.guardrailState === 'unguarded').length,
  };
}

export function clearPresetOwnedFacet(state: FacetState, preset: ApiKeyPresetId): FacetState {
  const next = { ...state };
  if (preset === 'used' || preset === 'never-used') delete next.usage;
  if (preset === 'guarded' || preset === 'unguarded') delete next.guardrails;
  return next;
}

function matchesPreset(row: ApiKeyConsoleRow, preset: ApiKeyPresetId): boolean {
  if (preset === 'used' || preset === 'never-used') return row.usageState === preset;
  if (preset === 'guarded' || preset === 'unguarded') return row.guardrailState === preset;
  return true;
}

function createdByLabel(apiKey: ProjectApiKey): string {
  if (!apiKey.createdByUserId) return 'Unknown';
  return apiKey.createdBy?.name || apiKey.createdBy?.email || 'Former member';
}
