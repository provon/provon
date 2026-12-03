import Activity from '@lucide/svelte/icons/activity';
import FlaskConical from '@lucide/svelte/icons/flask-conical';
import KeyRound from '@lucide/svelte/icons/key-round';
import Layers from '@lucide/svelte/icons/layers';
import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
import Server from '@lucide/svelte/icons/server';
import Settings from '@lucide/svelte/icons/settings';
import ShieldCheck from '@lucide/svelte/icons/shield-check';
import Sparkles from '@lucide/svelte/icons/sparkles';
import type { BreadcrumbSection, NavItem, SettingsMenuGroup } from './navigation-types';
import type { ProjectRoutePath } from '$lib/workspace/project-routes';
import { workbenchHostCapabilities } from '$workbench/host';

interface WorkspaceNavigationContext {
  projectHref(pathname: ProjectRoutePath): string;
}

export interface WorkspaceNavigation {
  /** Flat project destinations in product order; drives sidebar, launcher, and breadcrumbs. */
  navigation: NavItem[];
  breadcrumbSections: BreadcrumbSection[];
  settingsMenuGroups: SettingsMenuGroup[];
}

export function createWorkspaceNavigation({
  projectHref,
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
      id: 'guardrails',
      label: 'Guardrails',
      href: projectHref('/guardrails'),
      icon: ShieldCheck,
      match: (pathname: string) => pathname.startsWith('/guardrails'),
    },
    {
      id: 'traces',
      label: 'Traces',
      href: projectHref('/traces'),
      icon: Activity,
      match: (pathname: string) =>
        pathname.startsWith('/traces') ||
        pathname.startsWith('/conversations') ||
        pathname.startsWith('/users'),
    },
    {
      id: 'findings',
      label: 'Findings',
      href: projectHref('/findings'),
      icon: Sparkles,
      match: (pathname: string) => pathname.startsWith('/findings'),
    },
    {
      id: 'providers',
      label: 'Providers',
      href: projectHref('/providers'),
      icon: Server,
      match: (pathname: string) => pathname.startsWith('/providers'),
    },
    {
      id: 'models',
      label: 'Models',
      href: projectHref('/models'),
      icon: Layers,
      match: (pathname: string) => pathname.startsWith('/models'),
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
      description: 'Manage project keys for the AI Gateway, MCP gateway, and agent hooks.',
      match: (pathname: string) => pathname.startsWith('/api-keys'),
    },
    {
      id: 'playground',
      label: 'Playground',
      href: projectHref('/playground'),
      icon: FlaskConical,
      match: (pathname: string) => pathname.startsWith('/playground'),
    },
  ];

  const breadcrumbSections: BreadcrumbSection[] = [
    { label: 'Providers', href: projectHref('/providers'), icon: Server },
    { label: 'Playground', href: projectHref('/playground'), icon: FlaskConical },
    { label: 'Guardrails', href: projectHref('/guardrails'), icon: ShieldCheck },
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
