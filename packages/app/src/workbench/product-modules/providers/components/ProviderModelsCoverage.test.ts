import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./ProviderModelsCoverage.svelte', import.meta.url), 'utf8');

describe('provider models coverage reuse', () => {
  it('renders the shared ModelOptionList instead of a private row implementation', () => {
    expect(source).toContain("import ModelOptionList from './ModelOptionList.svelte'");
    expect(source).toContain('<ModelOptionList');
    // Try/Playground hand-off is delegated to the shared list.
    expect(source).toContain('{onOpenModel}');
    // The provider label is redundant inside a provider detail.
    expect(source).toContain('showProviderLabel={false}');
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
