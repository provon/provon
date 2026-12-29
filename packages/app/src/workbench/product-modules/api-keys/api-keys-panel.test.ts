import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string): string => readFileSync(resolve(here, name), 'utf8');

const panel = read('./ApiKeysPanel.svelte');
const console = read('./ApiKeysConsole.svelte');
const limitEditor = read('./LimitEditor.svelte');

describe('API keys panel inside the settings overlay', () => {
  it('renders key details as a dialog above the settings overlay', () => {
    expect(console).not.toContain('ResizableDetailDrawer');
    expect(console).toContain('<Dialog.Root');
    expect(console).toContain('z-(--z-popover)');
  });

  it('keeps every panel dialog above the settings overlay', () => {
    for (const match of panel.matchAll(/<(?:Dialog|AlertDialog)\.Content\b[^>]*>/g)) {
      expect(match[0]).toContain('z-(--z-popover)');
    }
    expect(panel).toContain('z-(--z-popover)');
  });

  it('refreshes through the section instead of SvelteKit invalidateAll', () => {
    expect(panel).toContain('onReload');
    expect(panel).not.toContain('invalidateAll');
    expect(console).not.toContain('invalidateAll');
    expect(limitEditor).not.toContain('invalidateAll');
  });
});
