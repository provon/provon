import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string): string => readFileSync(resolve(here, name), 'utf8');

const panel = read('./MemoryPanel.svelte');
const detail = read('./MemoryDetail.svelte');

describe('Memory panel inside the settings overlay', () => {
  it('renders memory details as a dialog above the settings overlay', () => {
    expect(panel).not.toContain('ResizableDetailDrawer');
    expect(panel).toContain('<Dialog.Root');
    expect(panel).toContain('z-(--z-popover)');
  });

  it('keeps every panel dialog above the settings overlay', () => {
    for (const source of [panel, detail]) {
      for (const match of source.matchAll(/<(?:Dialog|AlertDialog)\.Content\b[^>]*>/g)) {
        expect(match[0]).toContain('z-(--z-popover)');
      }
    }
  });

  it('refreshes through the section instead of SvelteKit invalidateAll', () => {
    expect(panel).toContain('onReload');
    expect(panel).not.toContain('invalidateAll');
    expect(panel).not.toContain('listAllMemories');
    expect(detail).not.toContain('invalidateAll');
    expect(detail).not.toContain('setPageBreadcrumb');
  });
});
