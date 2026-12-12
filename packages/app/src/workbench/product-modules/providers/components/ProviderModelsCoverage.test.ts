import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./ProviderModelsCoverage.svelte', import.meta.url), 'utf8');

describe('provider models coverage links', () => {
  it('links the inventory without query parameters the Models page does not read', () => {
    expect(source).toContain('workspaceProjectRoutes.models(projectSlug)');
    expect(source).not.toContain('URLSearchParams');
    expect(source).not.toContain('q: row.modelId');
  });
});
