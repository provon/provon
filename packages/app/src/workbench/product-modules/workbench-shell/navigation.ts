import Activity from '@lucide/svelte/icons/activity';
import Brain from '@lucide/svelte/icons/brain';
import KeyRound from '@lucide/svelte/icons/key-round';
import Layers from '@lucide/svelte/icons/layers';
import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
import ListTodo from '@lucide/svelte/icons/list-todo';
import Settings from '@lucide/svelte/icons/settings';
import ScrollText from '@lucide/svelte/icons/scroll-text';
import Sparkles from '@lucide/svelte/icons/sparkles';
import type { BreadcrumbSection, NavItem, SettingsMenuGroup } from './navigation-types';
import type { ProjectRoutePath } from '$lib/workspace/project-routes';
import { workbenchHostCapabilities } from '$workbench/host';

interface WorkspaceNavigationContext {
  projectHref(pathname: ProjectRoutePath): string;
  /** Canonical Settings → Models URL for the active project. */
  modelsSettingsHref(): string;
}

export interface WorkspaceNavigation {
  /** Flat project destinations in product order; drives sidebar, launcher, and breadcrumbs. */
  navigation: NavItem[];
  breadcrumbSections: BreadcrumbSection[];
  settingsMenuGroups: SettingsMenuGroup[];
}

export function createWorkspaceNavigation({
  projectHref,
  modelsSettingsHref,
}: WorkspaceNavigationContext): WorkspaceNavigation {
  const navigation: NavItem[] = [
    {
      id: 'dashboard',
      label: 'Dashboard',
      breadcrumbLabel: 'Dashboard',
      href: projectHref('/dashboard'),
      icon: LayoutDashboard,
      match: (pathname: string) => pathname.startsWith('/dashboard'),
    },
    {
      id: 'tasks',
      label: 'Tasks',
      breadcrumbLabel: 'Tasks',
      href: projectHref('/tasks'),
      icon: ListTodo,
      description: 'Dispatch tasks to agents on your computers and follow their runs.',
      match: (pathname: string) => pathname.startsWith('/tasks'),
    },
    {
      id: 'rules',
      label: 'Rules',
      breadcrumbLabel: 'Rules',
      href: projectHref('/rules'),
      icon: ScrollText,
      match: (pathname: string) => pathname.startsWith('/rules'),
    },
    {
      id: 'traces',
      label: 'Sessions',
      href: projectHref('/sessions'),
      icon: Activity,
      match: (pathname: string) =>
        pathname.startsWith('/sessions') || pathname.startsWith('/users'),
    },
    {
      id: 'findings',
      label: 'Findings',
      href: projectHref('/findings'),
      icon: Sparkles,
      match: (pathname: string) => pathname.startsWith('/findings'),
    },
    {
      id: 'memories',
      label: 'Memories',
      href: projectHref('/memories'),
      icon: Brain,
      description: 'Durable project facts and preferences extracted from settled conversations.',
      match: (pathname: string) => pathname.startsWith('/memories'),
    },
    ...(workbenchHostCapabilities.mcp
      ? [
          {
            id: 'mcp',
            label: 'MCP',
            href: projectHref('/mcp'),
            icon: { href: '/icons/mcp.svg', mode: 'mask' as const },
            description:
              'Register MCP and OpenAPI tool servers with managed credentials and access policies.',
            match: (pathname: string) => pathname.startsWith('/mcp'),
          },
        ]
      : []),
    {
      id: 'api-keys',
      label: 'API keys',
      href: projectHref('/api-keys'),
      icon: KeyRound,
      description: 'Manage project keys for the SDK and agent-hook credentials.',
      match: (pathname: string) => pathname.startsWith('/api-keys'),
    },
  ];

  const modelsHref = modelsSettingsHref();

  const breadcrumbSections: BreadcrumbSection[] = [
    // Models is configured inside Project Settings. Provider connection
    // detail pages live under /providers/[provider]; this section keeps their
    // breadcrumb parent on the Settings → Models hub.
    {
      label: 'Models',
      href: modelsHref,
      icon: Layers,
      match: (pathname: string) => pathname.startsWith('/providers'),
    },
    // Playground is a per-model trial surface reached from Models; the page
    // itself contributes the "Chat/Decision playground" crumb.
    {
      label: 'Models',
      href: modelsHref,
      icon: Layers,
      match: (pathname: string) => pathname.startsWith('/playground'),
    },
    { label: 'Rules', href: projectHref('/rules'), icon: ScrollText },
    { label: 'Memories', href: projectHref('/memories'), icon: Brain },
    { label: 'API keys', href: projectHref('/api-keys'), icon: KeyRound },
    ...(workbenchHostCapabilities.mcp
      ? [
          {
            label: 'MCP gateway',
            href: projectHref('/mcp'),
            icon: { href: '/icons/mcp.svg', mode: 'mask' as const },
          },
        ]
      : []),
  ];

  const settingsMenuGroups: SettingsMenuGroup[] = [
    {
      id: 'account',
      items: workbenchHostCapabilities.accountSettings
        ? [
            {
              id: 'settings',
              label: 'Settings',
              href: '/settings/account/profile',
              icon: Settings,
              settings: true,
              shortcut: '⌘,',
            },
          ]
        : [],
    },
    { id: 'workspace', items: [] },
  ].filter((group) => group.items.length > 0);

  return {
    navigation,
    breadcrumbSections,
    settingsMenuGroups,
  };
}
