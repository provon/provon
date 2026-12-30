import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const source = readFileSync(fileURLToPath(new URL('./error.svelte', import.meta.url)), 'utf8');

describe('Workbench error page', () => {
  it('presents a product-level 404 without exposing raw server error details', () => {
    expect(source).toContain('isNotFound = $derived(page.status === 404)');
    expect(source).toContain('Page not found');
    expect(source).toContain('The link may be outdated');
    expect(source).not.toContain('page.error');
  });

  it('offers recovery actions for missing pages and retry for server failures', () => {
    expect(source).toContain('Go to workspace');
    expect(source).toContain('Go back');
    expect(source).toContain('Try again');
    expect(source).toContain('window.location.reload()');
  });

  it('leads with the human-readable title and keeps the status code in a quiet badge', () => {
    expect(source).toContain('Error {page.status}');
    expect(source).toContain('font-size: var(--text-heading)');
    expect(source).not.toContain('var(--text-display)');
  });

  it('pairs the primary action with an outlined pill instead of muted bare text', () => {
    expect(source).toContain('variant="outline"');
    expect(source).not.toContain('variant="ghost"');
  });

  it('gives immediate retry feedback and re-arms when restored from bfcache', () => {
    expect(source).toContain('isRetrying = $state(false)');
    expect(source).toContain('disabled={isRetrying}');
    expect(source).toContain('pageshow');
  });
});
