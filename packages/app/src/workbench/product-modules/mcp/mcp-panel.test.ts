import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string): string => readFileSync(resolve(here, name), 'utf8');

function svelteSources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return svelteSources(path);
    return entry.name.endsWith('.svelte') ? [readFileSync(path, 'utf8')] : [];
  });
}

const panel = read('./McpPanel.svelte');
const detailPanel = read('./components/McpDetailPanel.svelte');
const controller = read('./components/McpConnectionController.svelte');
const overlaySources = [panel, detailPanel, ...svelteSources(resolve(here, 'components'))];

describe('MCP panel inside the settings overlay', () => {
  it('keeps every MCP dialog and menu above the settings overlay', () => {
    for (const source of overlaySources) {
      for (const match of source.matchAll(
        /<(?:Dialog|AlertDialog|DropdownMenu)\.Content\b[^>]*>/g,
      )) {
        expect(match[0]).toContain('z-(--z-popover)');
      }
    }
    expect(panel).toContain('z-(--z-popover)');
  });

  it('refreshes through the section instead of SvelteKit invalidateAll or route navigation', () => {
    expect(panel).toContain('onReload');
    expect(panel).not.toContain('invalidateAll');
    expect(panel).not.toContain('$app/');
    expect(panel).not.toContain('workspaceProjectRoutes');
    expect(detailPanel).not.toContain('invalidateAll');
    expect(detailPanel).not.toContain('$app/');
    expect(controller).not.toContain('invalidateAll');
    expect(controller).not.toContain('$app/');
    for (const source of svelteSources(here)) {
      expect(source).not.toContain('invalidateAll');
    }
  });

  it('drills into details with a back callback instead of a back href', () => {
    expect(detailPanel).toContain('onBack');
    expect(detailPanel).not.toContain('backHref=');
    expect(detailPanel).not.toContain('workspaceProjectRoutes');
  });
});
