import { describe, expect, it, vi } from 'vitest';
vi.mock('$workbench/host', () => ({
  workbenchHostCapabilities: {
    organizationSettings: true,
    accountSettings: true,
    authentication: true,
    mcp: true,
  },
}));
import { createWorkspaceNavigation } from './navigation';

function navigation() {
  return createWorkspaceNavigation({
    projectHref: (path) => `/projects/demo${path}`,
  });
}

describe('Workspace navigation model', () => {
  it('lists project destinations in security-gateway order', () => {
    expect(navigation().navigation.map((item) => item.id)).toEqual(['dashboard', 'findings']);
  });

  it('does not expose Models, Playground, Rules, API keys, Memories, or MCP as top-level destinations', () => {
    const ids = navigation().navigation.map((item) => item.id);
    expect(ids).not.toContain('models');
    expect(ids).not.toContain('playground');
    expect(ids).not.toContain('rules');
    expect(ids).not.toContain('api-keys');
    expect(ids).not.toContain('memories');
    expect(ids).not.toContain('mcp');
  });

  it('keeps commercial entries out of the neutral public navigation model', () => {
    const result = navigation();
    const allItems = [
      ...result.navigation,
      ...result.settingsMenuGroups.flatMap((group) => group.items),
    ];

    expect(
      allItems.some((item) => item.label === 'Billing' || item.href?.includes('/billing')),
    ).toBe(false);
  });

  it('exposes one settings entry that opens the overlay', () => {
    const items = navigation().settingsMenuGroups.flatMap((group) => group.items);
    expect(items).toEqual([
      {
        id: 'settings',
        label: 'Settings',
        href: '/settings/account/profile',
        icon: expect.anything(),
        settings: true,
        shortcut: '⌘,',
      },
    ]);
  });

  it('does not duplicate scope entries in the account menu', () => {
    const groups = navigation().settingsMenuGroups;
    expect(groups.map((group) => group.id)).toEqual(['account']);
    expect(groups[0]?.items.map((item) => item.id)).toEqual(['settings']);
  });
});
