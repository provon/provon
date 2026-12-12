import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./page.svelte', import.meta.url), 'utf8');

describe('provider detail models navigation', () => {
  it('routes decision providers to the decision inventory', () => {
    expect(source).toContain('workspaceProjectRoutes.modelsDecision(data.projectSlug)');
    expect(source).toContain('workspaceProjectRoutes.models(data.projectSlug)');
    expect(source).toContain('const backHref = $derived(modelsHref);');
  });

  it('does not attach query parameters the Models page does not read', () => {
    expect(source).not.toContain("kind: 'decision'");
    expect(source).not.toContain("view: 'all'");
    expect(source).not.toContain('provider: provider.value');
  });
});
