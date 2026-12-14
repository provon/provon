import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const PAGE_PATH = resolve(__dirname, 'ProvidersInventoryPage.svelte');
const page = readFileSync(PAGE_PATH, 'utf8');

/**
 * The toolbar keeps the family switch and the routing controls. The old
 * `live/total` fraction counter was removed: provider health already appears on
 * the Configured rows and cards. Available-model counts now ride on the Chat /
 * Decision switch tabs, matching the count in the Available models section.
 */
describe('providers toolbar status', () => {
  const toolbar = page.slice(page.indexOf('<PageToolbar'), page.indexOf('</PageToolbar>'));

  it('extracts the toolbar region for inspection', () => {
    expect(toolbar.length).toBeGreaterThan(0);
  });

  it('keeps redundant counters out of the toolbar', () => {
    // Strip comments first so the rationale explaining a removal does not read
    // as the markup itself.
    const markup = toolbar.replace(/<!--[\s\S]*?-->/g, '');
    expect(markup).not.toContain('matrixOverviewStats');
  });

  it('removes the live/total StatusCount counter', () => {
    expect(toolbar).not.toContain('<StatusCount');
    expect(page).not.toContain('liveProviderCount');
    expect(page).not.toContain('configuredProviderRows');
    expect(page).not.toContain('providersNeedingAttention');
  });

  it('passes each family available-model count into the switch', () => {
    expect(toolbar).toContain('{chatModelCount}');
    expect(toolbar).toContain('{decisionModelCount}');
  });

  it('does not expose a gateway pause switch in the toolbar', () => {
    // The gateway is not publicly released, so the toolbar carries no pause
    // control; a paused project still reports its paused status on the rows.
    expect(toolbar).not.toContain('<Switch');
    expect(toolbar).not.toContain('aria-label="API routing"');
    expect(page).toContain("if (gatewayPaused) {\n      return { label: 'Paused'");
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
