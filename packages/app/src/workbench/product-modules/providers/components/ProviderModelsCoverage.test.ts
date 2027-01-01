import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./ProviderModelsCoverage.svelte', import.meta.url), 'utf8');

describe('provider models coverage reuse', () => {
  it('reuses the shared ConfiguredModelsTable control with identical interactions', () => {
    expect(source).toContain("import ConfiguredModelsTable from './ConfiguredModelsTable.svelte'");
    expect(source).toContain('<ConfiguredModelsTable');
    // The provider detail keeps its own title/Add header, so the shared control
    // renders without its standalone heading.
    expect(source).toContain('showHeading={false}');
    // The provider label is redundant inside a provider detail.
    expect(source).toContain('showProviderLabel={false}');
    // Search/sort/edit/delete need the organization keys and a refresh callback.
    expect(source).toContain('providerKeys={keys}');
    expect(source).toContain('onChanged={handleModelsSaved}');
    // Try/Playground hand-off is delegated to the shared list.
    expect(source).toContain('{onOpenModel}');
  });

  it('prefers manifest options but falls back to inventory-derived options', () => {
    expect(source).toContain('modelOptions');
    expect(source).toContain('selectConfiguredModelRows(rows).map(toOption)');
  });

  it('keeps the Add models entry and the blocked-key empty state', () => {
    expect(source).toContain('AddModelsDialog');
    expect(source).toContain('Connect a key to route models');
  });
});
