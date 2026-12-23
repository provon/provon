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

  it('lets entry pages scroll when the viewport is shorter than the content', () => {
    expect(source).toContain('overflow-y: auto');
    expect(source).toContain('overflow: visible');
  });

  it('tightens the entry spacing on short viewports', () => {
    expect(source).toContain('@media (max-height: 760px)');
  });

  it('lets full-bleed entry pages own their padding', () => {
    expect(source).toContain('class:full-bleed={fullBleed}');
    expect(source).toContain('.entry-page-layout.full-bleed');
  });
});
