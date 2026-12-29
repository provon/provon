import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const PANEL_PATH = resolve(__dirname, './McpPanel.svelte');
const panel = readFileSync(PANEL_PATH, 'utf8');

/**
 * The MCP header states the project's exposure as published/total tools and
 * keeps the single add entry. Transport health ("live MCPs") is a precondition,
 * not the product promise, and it is deliberately absent from the header. The
 * project-wide gateway pause switch is not exposed in the product UI.
 */
describe('mcp toolbar status', () => {
  const toolbar = panel.slice(panel.indexOf('<header'), panel.indexOf('</header>'));

  it('extracts the toolbar region for inspection', () => {
    expect(toolbar.length).toBeGreaterThan(0);
    expect(toolbar).toContain('MCP gateway');
  });

  it('states published tools as a fraction of the catalog', () => {
    expect(toolbar).toContain('tools published');
    expect(toolbar).toContain('exposure.published');
    expect(toolbar).toContain('exposure.total');
  });

  it('offers the attention filter and the single add entry', () => {
    expect(toolbar).toContain('attention');
    expect(toolbar).toContain('Add server');
    expect(toolbar).not.toContain('Import OpenAPI');
  });

  it('offers a project-level Connect agent entry for every connectable server', () => {
    expect(toolbar).toContain('<McpUsageGuide');
    expect(toolbar).toContain('targets={connectTargets}');
    expect(toolbar).toContain('Publish a tool before connecting an agent.');
  });

  it('no longer reports transport availability as the headline metric', () => {
    expect(toolbar).not.toContain('liveMcpCount');
    expect(toolbar).not.toContain('mcpConnectionStatus');
    expect(panel).not.toContain("href: '/icons/mcp.svg'");
  });

  it('keeps no gateway switch and no view switch', () => {
    expect(toolbar).not.toContain('<Switch');
    expect(toolbar).not.toContain('aria-label="MCP gateway"');
    expect(toolbar).not.toContain('<Segmented');
  });
});
