import { afterEach, describe, expect, it, vi } from 'vitest';
import { load } from './page';

const host = vi.hoisted(() => ({ mcp: true }));
vi.mock('$workbench/host', () => ({ workbenchHostCapabilities: host }));

afterEach(() => {
  host.mcp = true;
});

function loadUrl(pathname: string) {
  return load({
    url: new URL(`https://app${pathname}`),
    params: { projectId: 'acme', section: 'mcp' },
    parent: async () => ({}),
    depends: () => {},
    route: { id: '/settings/projects/[projectId]/[section]', optional: [] },
  } as Parameters<typeof load>[0]);
}

describe('settings project section load', () => {
  it('accepts the MCP section when the host enables the capability', async () => {
    await expect(loadUrl('/settings/projects/acme/mcp')).resolves.toEqual({});
  });

  it('returns 404 for the MCP section when the host hides MCP', async () => {
    host.mcp = false;
    await expect(loadUrl('/settings/projects/acme/mcp')).rejects.toMatchObject({ status: 404 });
  });

  it('still accepts other project sections while MCP is hidden', async () => {
    host.mcp = false;
    await expect(loadUrl('/settings/projects/acme/rules')).resolves.toEqual({});
  });

  it('redirects unknown paths to the default settings section', async () => {
    await expect(loadUrl('/settings/projects/acme/unknown')).rejects.toMatchObject({ status: 303 });
  });
});
