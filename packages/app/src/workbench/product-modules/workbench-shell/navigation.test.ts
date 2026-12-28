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
    modelsSettingsHref: () => '/settings/projects/demo/models',
  });
}

describe('Workspace navigation model', () => {
  it('lists project destinations in security-gateway order', () => {
    expect(navigation().navigation.map((item) => item.id)).toEqual([
      'dashboard',
      'tasks',
      'rules',
      'traces',
      'findings',
      'memories',
      'mcp',
      'api-keys',
    ]);
  });

  it('points the Providers breadcrumb section at Settings → Models', () => {
    const modelsSection = navigation().breadcrumbSections.find(
      (item) => item.label === 'Models' && item.match?.('/providers/openai') === true,
    );
    expect(modelsSection).toBeDefined();
    expect(modelsSection?.href).toBe('/settings/projects/demo/models');
    const match = modelsSection?.match;
    expect(typeof match === 'function' && match('/providers/openai')).toBe(true);
  });

  it('uses Models as the Playground breadcrumb parent', () => {
    const playgroundSection = navigation().breadcrumbSections.find((item) =>
      item.match?.('/playground'),
    );
    expect(playgroundSection?.label).toBe('Models');
    expect(playgroundSection?.href).toBe('/settings/projects/demo/models');
    expect(playgroundSection?.match?.('/playground/decisions')).toBe(true);
  });

  it('does not expose Models or Playground as top-level destinations', () => {
    const ids = navigation().navigation.map((item) => item.id);
    expect(ids).not.toContain('models');
    expect(ids).not.toContain('playground');
  });

  it('keeps commercial entries out of the neutral public navigation model', () => {
    const result = navigation();
    const allItems = [
      ...result.navigation,
      ...result.settingsMenuGroups.flatMap((group) => group.items),
      ...result.breadcrumbSections,
    ];

    expect(
      allItems.some((item) => item.label === 'Billing' || item.href.includes('/billing')),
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

  it('does not add settings shortcuts to product breadcrumbs', () => {
    expect(navigation().breadcrumbSections.some((item) => item.label.includes('settings'))).toBe(
      false,
    );
  });
});
