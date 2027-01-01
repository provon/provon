import CircleDollarSign from '@lucide/svelte/icons/circle-dollar-sign';
import { describe, expect, it } from 'vitest';
import type { WorkspaceOrganization, WorkspaceProject } from '@provon/api/workbench/api-types';
import {
  buildSettingsNavigation,
  filterSettingsNavigation,
  settingsNavigationLabel,
} from './settings-navigation';

const organization = {
  id: 'org_1',
  slug: 'acme',
  name: 'Acme',
  role: 'OWNER',
  kind: 'standard',
} satisfies WorkspaceOrganization;

const project = {
  id: 'project_1',
  slug: 'checkout',
  organizationId: 'org_1',
  name: 'Checkout',
  description: '',
  activatedAt: null,
  role: 'ADMIN',
} satisfies WorkspaceProject;

describe('settings navigation', () => {
  it('groups account, workspace, agents, and project settings', () => {
    const groups = buildSettingsNavigation({
      accountSettingsEnabled: true,
      organization,
      project,
      canDeleteProject: true,
      mcpEnabled: true,
    });
    expect(groups.map((group) => group.label)).toEqual([
      'Account',
      'Workspace',
      'Agents',
      'Project',
    ]);
    expect(groups[0]?.items.map((item) => item.label)).toEqual(['Profile', 'Security']);
    expect(groups[1]?.items.map((item) => item.label)).toEqual([
      'General',
      'Members',
      'API keys',
      'Models',
      'Rules',
      'Memories',
    ]);
    expect(groups[2]?.items.map(({ label, href }) => [label, href])).toEqual([
      ['Agent providers', '/settings/organizations/acme/providers'],
      ['Devices', '/settings/organizations/acme/devices'],
    ]);
    expect(groups[3]?.items.map((item) => item.label)).toEqual([
      'General',
      'Access',
      'MCP',
      'Danger zone',
    ]);
  });

  it('hides MCP when the host does not enable the capability', () => {
    const groups = buildSettingsNavigation({
      accountSettingsEnabled: true,
      organization,
      project,
      canDeleteProject: true,
      mcpEnabled: false,
    });
    expect(
      groups.find((group) => group.id === 'project')?.items.some((item) => item.id === 'mcp'),
    ).toBe(false);
  });

  it('keeps danger zone visible without depending on the active route', () => {
    const accountGroups = buildSettingsNavigation({
      accountSettingsEnabled: true,
      organization,
      project,
      canDeleteProject: true,
      mcpEnabled: false,
    });
    expect(
      accountGroups
        .find((group) => group.id === 'project')
        ?.items.find((item) => item.id === 'danger')?.href,
    ).toBe('/settings/projects/checkout/danger');

    const viewerGroups = buildSettingsNavigation({
      accountSettingsEnabled: true,
      organization,
      project: { ...project, role: 'VIEWER' },
      canDeleteProject: false,
      mcpEnabled: false,
    });
    expect(
      viewerGroups
        .find((group) => group.id === 'project')
        ?.items.some((item) => item.id === 'danger'),
    ).toBe(false);
  });

  it('omits unavailable scopes', () => {
    const groups = buildSettingsNavigation({
      accountSettingsEnabled: true,
      organization: null,
      project: null,
      canDeleteProject: false,
      mcpEnabled: false,
    });
    expect(groups.map((group) => group.id)).toEqual(['account']);
  });

  it('appends host extension items as full-page settings pages', () => {
    const groups = buildSettingsNavigation({
      accountSettingsEnabled: true,
      organization,
      project,
      canDeleteProject: true,
      mcpEnabled: false,
      extensionItems: [
        {
          id: 'saas-billing',
          label: 'Billing & plan',
          href: '/organizations/acme/billing',
          icon: CircleDollarSign,
        },
      ],
    });
    const billing = groups
      .find((group) => group.id === 'workspace')
      ?.items.find((item) => item.id === 'saas-billing');
    expect(billing).toMatchObject({
      label: 'Billing & plan',
      href: '/organizations/acme/billing',
      fullPage: true,
    });
    expect(filterSettingsNavigation(groups, 'billing').flatMap((group) => group.items)).toEqual([
      billing,
    ]);
  });

  it('keeps an in-overlay extension item in the workspace group', () => {
    const groups = buildSettingsNavigation({
      accountSettingsEnabled: true,
      organization,
      project,
      canDeleteProject: true,
      mcpEnabled: false,
      extensionItems: [
        {
          id: 'saas-billing',
          label: 'Billing & plan',
          href: '/settings/organizations/acme/billing',
          icon: CircleDollarSign,
          fullPage: false,
        },
      ],
    });
    const billing = groups
      .find((group) => group.id === 'workspace')
      ?.items.find((item) => item.id === 'saas-billing');
    expect(billing).toMatchObject({
      label: 'Billing & plan',
      href: '/settings/organizations/acme/billing',
      fullPage: false,
    });
  });

  it('filters by item or group label', () => {
    const groups = buildSettingsNavigation({
      accountSettingsEnabled: true,
      organization,
      project,
      canDeleteProject: true,
      mcpEnabled: false,
    });
    expect(filterSettingsNavigation(groups, 'security').map((group) => group.id)).toEqual([
      'account',
    ]);
    expect(filterSettingsNavigation(groups, 'workspace').map((group) => group.id)).toEqual([
      'workspace',
    ]);
    expect(filterSettingsNavigation(groups, 'missing')).toEqual([]);
    expect(settingsNavigationLabel(groups, '/settings/projects/checkout/access')).toBe(
      'Project · Access',
    );
  });
});
