import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
import Settings from '@lucide/svelte/icons/settings';
import Sparkles from '@lucide/svelte/icons/sparkles';
import type { NavItem, SettingsMenuGroup } from './navigation-types';
import type { ProjectRoutePath } from '$lib/workspace/project-routes';
import { workbenchHostCapabilities } from '$workbench/host';

interface WorkspaceNavigationContext {
  projectHref(pathname: ProjectRoutePath): string;
}

export interface WorkspaceNavigation {
  /** Flat project destinations in product order; drives the sidebar navigation. */
  navigation: NavItem[];
  settingsMenuGroups: SettingsMenuGroup[];
}

export function createWorkspaceNavigation({
  projectHref,
}: WorkspaceNavigationContext): WorkspaceNavigation {
  const navigation: NavItem[] = [
    {
      id: 'dashboard',
      label: 'Dashboard',
      href: projectHref('/dashboard'),
      icon: LayoutDashboard,
      match: (pathname: string) => pathname.startsWith('/dashboard'),
    },
    {
      id: 'findings',
      label: 'Findings',
      href: projectHref('/findings'),
      icon: Sparkles,
      match: (pathname: string) => pathname.startsWith('/findings'),
    },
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
    settingsMenuGroups,
  };
}
