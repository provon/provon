import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(resolve(__dirname, 'PageStack.svelte'), 'utf8');
const appCss = readFileSync(resolve(__dirname, '../../styles/app.css'), 'utf8');

describe('PageStack desktop window chrome', () => {
  it('renders the drag band before page content so controls subtract themselves', () => {
    expect(source).toContain('data-window-drag-controls');
    expect(source).toContain('data-scroll={overflow}');
    expect(source.indexOf('page-stack-drag-band')).toBeLessThan(
      source.indexOf('{@render children?.()}'),
    );
    expect(source).toContain('data-window-drag');
  });

  it('shares the chrome-row band with page rows and leaves contained rows in charge', () => {
    expect(appCss).toContain(':is([data-window-drag], [data-window-chrome-row])');
    expect(appCss).toMatch(
      /:where\([\s\S]*?\[data-window-drag-controls\],\s*\[data-window-chrome-row\][\s\S]*?\)\s*:is\(/,
    );
    expect(appCss).toContain('--provon-frame-chrome-row-height');
    expect(appCss).toContain(
      "html[data-platform] [data-slot='page-stack']:not([data-bleed]) .page-stack-drag-band",
    );
    expect(appCss).toContain("[data-scroll='contained']:has([data-window-chrome-row])");
    expect(appCss).toContain('html[data-platform][data-fullscreen]');
  });
});
