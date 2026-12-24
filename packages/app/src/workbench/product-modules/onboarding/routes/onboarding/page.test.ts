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

  it('sequences Workspace, Connect and Rule without a separate Discover step', () => {
    expect(source).toContain('const steps = ONBOARDING_STEPS;');
    expect(source).toContain("data.stage === 'rule'");
    expect(source).toContain('<BaselineRulesCheck');
    expect(source).not.toContain("'discover'");
  });

  it('keeps Continue and do-later outside the scrolling main for Connect and Rule', () => {
    const mainEnd = source.indexOf('</main>');
    const footerStart = source.indexOf('<footer');
    const footerEnd = source.indexOf('</footer>', footerStart);
    const footer = source.slice(footerStart, footerEnd);
    expect(footerStart).toBeGreaterThan(mainEnd);
    expect(source.slice(mainEnd, footerStart)).toContain(
      "{#if data.stage === 'connect' || (data.stage === 'rule' && !ruleVerified)}",
    );
    expect(footer).toContain('ruleHref');
    expect(footer).toContain('href={homeHref}');
    expect(footer).toContain('Continue');
    expect(footer).not.toContain('discoverHref');
  });

  it('reveals the completion state with Traces and Findings once the check passes', () => {
    expect(source).toContain('ruleVerified');
    expect(source).toContain("'Your guard loop is live'");
    expect(source).toContain('workspaceProjectRoutes.traces(data.project.slug)');
    expect(source).toContain('workspaceProjectRoutes.findings(data.project.slug)');
    expect(source).toContain('Open workspace');
  });

  it('re-checks project activation and delegates baseline verification', () => {
    expect(source).toContain('checkProjectActivation');
    expect(source).toContain('baselineRulesActive');
    expect(source).toContain('onVerifiedChange');
  });

  it('resets step state and remounts content when the step or project changes', () => {
    expect(source).toContain('function stageProjectIdentity');
    expect(source).toContain('{#key stageProjectIdentity(data)}');
    expect(source).toContain('if (identity === renderedIdentity) return;');
  });
});
