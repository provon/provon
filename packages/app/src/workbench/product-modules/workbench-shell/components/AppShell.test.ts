import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(resolve(__dirname, 'AppShell.svelte'), 'utf8');

describe('AppShell desktop window chrome', () => {
  it('keeps fixed chrome controls after page drag rows in document order', () => {
    const contentEnd = source.indexOf('{@render children?.()}');
    const reopen = source.indexOf('<SidebarReopenTrigger');
    const resize = source.indexOf('<SidebarResizeHandle');

    expect(reopen).toBeGreaterThan(contentEnd);
    expect(resize).toBeGreaterThan(contentEnd);
  });
});
