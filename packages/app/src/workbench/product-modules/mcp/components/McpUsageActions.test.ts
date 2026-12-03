import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const actions = readFileSync(resolve(__dirname, 'McpUsageActions.svelte'), 'utf8');
const guide = readFileSync(resolve(__dirname, 'McpUsageGuide.svelte'), 'utf8');

describe('MCP usage actions', () => {
  it('keeps Playground trial separate from the MCP connection popover', () => {
    expect(actions).toContain('Try in Playground');
    expect(actions).toContain('<McpUsageGuide');
    expect(guide).toContain('<Popover.Root');
    expect(guide).not.toContain('<Sheet.Root');
    expect(guide).not.toContain('<Tabs.Root');
    expect(guide).not.toContain('Try in Provon');
    // A portaled Select inside the popover renders below its overlay; the
    // target picker must stay a native select so the dropdown is usable.
    expect(guide).toContain('<select');
    expect(guide).not.toContain('import * as Select');
    expect(guide).not.toContain('Verify the connection');
    expect(guide).not.toContain('Try a real task');
    expect(guide).not.toContain('Project API key required');
  });
});
