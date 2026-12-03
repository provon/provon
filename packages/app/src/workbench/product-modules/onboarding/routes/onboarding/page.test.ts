import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('./page.svelte', import.meta.url), 'utf8');

describe('onboarding page Connect flow', () => {
  it('bounds only Connect to the viewport', () => {
    expect(source).toContain("viewportBound={data.stage === 'connect'}");
  });

  it('keeps Continue and do-later outside the scrolling main, only in Connect', () => {
    const mainEnd = source.indexOf('</main>');
    const footerStart = source.indexOf('<footer');
    const footerEnd = source.indexOf('</footer>', footerStart);
    const footer = source.slice(footerStart, footerEnd);
    expect(footerStart).toBeGreaterThan(mainEnd);
    expect(source.slice(mainEnd, footerStart)).toContain("{#if data.stage === 'connect'}");
    expect(footer).toContain('href={data.discoverHref}');
    expect(footer).toContain('href={data.homeHref}');
    expect(footer).toContain('Continue when your first run is complete');
  });
});
