import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const PAGE_PATH = resolve(__dirname, 'ProvidersInventoryPage.svelte');
const page = readFileSync(PAGE_PATH, 'utf8');

/**
 * The toolbar used to carry three counters — `n live`, `n available` and `n/m keys ready`. Because
 * live providers are a subset of configured ones, a healthy project rendered the same number twice,
 * and `available` duplicated the count already shown on the Configured section header. These guards
 * keep the toolbar down to the single `live/total` fraction that a glance actually needs — the same
 * shared status count the MCP and Guardrails toolbars use, so healthy (`4/4`), degraded (`3/4`) and
 * paused (`0/4`) all read identically. The gateway state is driven by the switch in the right-hand
 * control cluster, and provider search lives in the capability matrix rather than the toolbar.
 */
describe('providers toolbar status', () => {
  const toolbar = page.slice(page.indexOf('<PageToolbar'), page.indexOf('</PageToolbar>'));

  it('extracts the toolbar region for inspection', () => {
    expect(toolbar).toContain('AI Gateway');
    expect(toolbar.length).toBeGreaterThan(0);
  });

  it('states provider health once instead of three overlapping counters', () => {
    // `available` restated the Configured header, and the key tally belongs to the rows. Strip
    // comments first so the rationale explaining the removal does not read as the markup itself.
    const markup = toolbar.replace(/<!--[\s\S]*?-->/g, '');
    expect(markup).not.toContain('available');
    expect(markup).not.toContain('keys ready');
    expect(markup).not.toContain('matrixOverviewStats');
  });

  it('states live providers as a fraction of the configured total in every state', () => {
    // A bare `5 live` cannot distinguish "all good" from "5 of 9 up"; the same `live/total`
    // fraction covers healthy, degraded (unconfigured keys), and paused (gateway off) states.
    expect(toolbar).toContain('<StatusCount');
    expect(toolbar).toContain('value={liveProviderCount}');
    expect(toolbar).toContain('total={configuredProviderRows.length}');
    expect(toolbar).not.toContain('providersNeedingAttention');
    expect(page).not.toContain('providersNeedingAttention');
  });

  it('drives the gateway state from the switch in the right cluster', () => {
    // Per-provider badges keep their own operational status wording when routing is disabled.
    expect(toolbar).toContain('<Switch');
    expect(toolbar).toContain('checked={gatewaySwitchChecked}');
    expect(toolbar).toContain('disabled={gatewayStatusSubmitting}');
    expect(toolbar).toContain('aria-label="AI Gateway routing"');
    expect(toolbar).not.toContain('gatewayStatusValue');
    expect(page).toContain("if (gatewayPaused) {\n      return { label: 'Paused'");
  });

  it('uses the shared status count for the zero state', () => {
    // No provider-specific empty state: an empty project renders 0/0, like every other total.
    expect(toolbar.match(/<StatusCount/g)).toHaveLength(1);
    expect(toolbar).not.toContain('length === 0');
  });

  it('lets the row and section chrome keep the details the toolbar dropped', () => {
    // Dropping a metric is only safe because these still report it.
    expect(page).toContain('{readyKeys}/{providerKeys.length} keys ready');
    expect(page).toContain('>Configured<');
    expect(page).toContain(
      "{configuredGroup.length} {configuredGroup.length === 1 ? 'provider' : 'providers'}",
    );
  });
});
