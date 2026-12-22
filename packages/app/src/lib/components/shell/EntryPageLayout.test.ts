import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(resolve(__dirname, 'EntryPageLayout.svelte'), 'utf8');

describe('EntryPageLayout desktop window chrome', () => {
  it('keeps entry pages draggable and clear of the traffic lights on desktop', () => {
    expect(source).toContain('data-window-drag');
    expect(source).toContain('--provon-titlebar-height');
    expect(source).toContain('html[data-platform]');
    expect(source).toContain('html[data-platform][data-fullscreen]');
  });
});
