import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('./page.svelte', import.meta.url), 'utf8');

describe('onboarding page guided path', () => {
  it('keeps the onboarding card within the viewport for every stage', () => {
    expect(source).toContain('<EntryPageLayout viewportBound>');
    expect(source).not.toContain('bounded-shell');
    expect(source).toMatch(/\.onboarding-shell\s*\{[^}]*max-height:\s*min\(680px, 100%\)/);
    expect(source).toMatch(/\.onboarding-content\s*\{[^}]*overflow:\s*auto/);
  });

  it('sequences Workspace, Connect, Rule and Discover', () => {
    expect(source).toContain("const steps = ['Workspace', 'Connect', 'Rule', 'Discover'] as const");
    expect(source).toContain("data.stage === 'rule'");
    expect(source).toContain('<FirstRuleSetup');
  });

  it('keeps Continue and do-later outside the scrolling main for Connect and Rule', () => {
    const mainEnd = source.indexOf('</main>');
    const footerStart = source.indexOf('<footer');
    const footerEnd = source.indexOf('</footer>', footerStart);
    const footer = source.slice(footerStart, footerEnd);
    expect(footerStart).toBeGreaterThan(mainEnd);
    expect(source.slice(mainEnd, footerStart)).toContain(
      "{#if data.stage === 'connect' || data.stage === 'rule'}",
    );
    expect(footer).toContain('data.ruleHref');
    expect(footer).toContain('data.discoverHref');
    expect(footer).toContain('href={data.homeHref}');
  });

  it('leads the final step to Traces and Findings', () => {
    expect(source).toContain('workspaceProjectRoutes.traces(data.project.slug)');
    expect(source).toContain('workspaceProjectRoutes.findings(data.project.slug)');
  });
});
