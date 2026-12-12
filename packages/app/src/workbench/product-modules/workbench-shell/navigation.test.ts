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
    expect(navigation().navigation.map((item) => item.id)).toEqual([
      'dashboard',
      'guardrails',
      'models',
      'traces',
      'findings',
      'mcp',
      'api-keys',
      'playground',
    ]);
  });

  it('keeps the Providers breadcrumb section for provider connection details', () => {
    const providersSection = navigation().breadcrumbSections.find(
      (item) => item.label === 'Providers',
    );
    expect(providersSection).toBeDefined();
    expect(providersSection?.href).toBe('/projects/demo/models');
    const match = providersSection?.match;
    expect(typeof match === 'function' && match('/providers/openai')).toBe(true);
    expect(typeof match === 'function' && match('/models')).toBe(false);
  });

  it('keeps Models highlighted on provider connection detail pages', () => {
    const models = navigation().navigation.find((item) => item.id === 'models');
    expect(models?.match?.('/providers/openai')).toBe(true);
    expect(models?.match?.('/models')).toBe(true);
    expect(models?.match?.('/guardrails')).toBe(false);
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
