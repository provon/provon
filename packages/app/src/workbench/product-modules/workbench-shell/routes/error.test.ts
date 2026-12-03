import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const source = readFileSync(fileURLToPath(new URL('./error.svelte', import.meta.url)), 'utf8');

describe('Workbench error page', () => {
  it('presents a product-level 404 without exposing raw server error details', () => {
    expect(source).toContain('isNotFound = $derived(page.status === 404)');
    expect(source).toContain('This page could not be found');
    expect(source).toContain('The link may be outdated');
    expect(source).not.toContain('page.error');
  });

  it('offers recovery actions for missing pages and retry for server failures', () => {
    expect(source).toContain('Go to workspace');
    expect(source).toContain('Go back');
    expect(source).toContain('Try again');
    expect(source).toContain('window.location.reload()');
  });
});
