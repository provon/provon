import Brain from '@lucide/svelte/icons/brain';
import Building2 from '@lucide/svelte/icons/building-2';
import FolderKanban from '@lucide/svelte/icons/folder-kanban';
import KeyRound from '@lucide/svelte/icons/key-round';
import Layers from '@lucide/svelte/icons/layers';
import Bot from '@lucide/svelte/icons/bot';
import Monitor from '@lucide/svelte/icons/monitor';
import ScrollText from '@lucide/svelte/icons/scroll-text';
import ShieldCheck from '@lucide/svelte/icons/shield-check';
import Trash2 from '@lucide/svelte/icons/trash-2';
import UserRound from '@lucide/svelte/icons/user-round';
import UserRoundCog from '@lucide/svelte/icons/user-round-cog';
import Users from '@lucide/svelte/icons/users';
import type { WorkspaceOrganization, WorkspaceProject } from '@provon/api/workbench/api-types';
import type { IconSource } from '$lib/components/ui/icon/icon-source';
import type { SettingsMenuGroupId } from '../workbench-shell/navigation-types';
import {
  accountSettingsHref,
  organizationSettingsHref,
  projectSettingsHref,
} from './settings-route';

export type SettingsNavItem = {
  id: string;
  label: string;
  href: string;
  icon: IconSource;
  danger?: boolean;
  /** Extension page that keeps its own full-page frame instead of the overlay. */
  fullPage?: boolean;
};

export type SettingsNavGroup = {
  id: string;
  label: string;
  items: SettingsNavItem[];
};

export type SettingsNavigationExtensionItem = {
  id: string;
  label: string;
  href: string;
  icon: IconSource;
  group?: SettingsMenuGroupId;
  fullPage?: boolean;
};

export type SettingsNavigationInput = {
  accountSettingsEnabled: boolean;
  organization: WorkspaceOrganization | null;
  project: WorkspaceProject | null;
  canDeleteProject: boolean;
  /** Hosts that hide the MCP capability also hide its Settings section. */
  mcpEnabled: boolean;
  extensionItems?: SettingsNavigationExtensionItem[];
};

const groupLabels: Record<SettingsMenuGroupId, string> = {
  account: 'Account',
  workspace: 'Workspace',
  project: 'Project',
};

export function buildSettingsNavigation({
  accountSettingsEnabled,
  organization,
  project,
  canDeleteProject,
  mcpEnabled,
  extensionItems = [],
}: SettingsNavigationInput): SettingsNavGroup[] {
  const groups: SettingsNavGroup[] = [];

  if (accountSettingsEnabled) {
    groups.push({
      id: 'account',
      label: 'Account',
      items: [
        {
          id: 'profile',
          label: 'Profile',
          href: accountSettingsHref('profile'),
          icon: UserRound,
        },
        {
          id: 'security',
          label: 'Security',
          href: accountSettingsHref('security'),
          icon: ShieldCheck,
        },
      ],
    });
  }

  if (organization) {
    groups.push({
      id: 'workspace',
      label: 'Workspace',
      items: [
        {
          id: 'general',
          label: 'General',
          href: organizationSettingsHref(organization.slug, 'general'),
          icon: Building2,
        },
        {
          id: 'members',
          label: 'Members',
          href: organizationSettingsHref(organization.slug, 'members'),
          icon: Users,
        },
        {
          id: 'api-keys',
          label: 'API keys',
          href: organizationSettingsHref(organization.slug, 'api-keys'),
          icon: KeyRound,
        },
        {
          id: 'models',
          label: 'Models',
          href: organizationSettingsHref(organization.slug, 'models'),
          icon: Layers,
        },
        {
          id: 'rules',
          label: 'Rules',
          href: organizationSettingsHref(organization.slug, 'rules'),
          icon: ScrollText,
        },
        {
          id: 'memories',
          label: 'Memories',
          href: organizationSettingsHref(organization.slug, 'memories'),
          icon: Brain,
        },
      ],
    });
  }

  if (organization) {
    groups.push({
      id: 'agents',
      label: 'Agents',
      items: [
        {
          id: 'providers',
          label: 'Agent providers',
          href: organizationSettingsHref(organization.slug, 'providers'),
          icon: Bot,
        },
        {
          id: 'devices',
          label: 'Devices',
          href: organizationSettingsHref(organization.slug, 'devices'),
          icon: Monitor,
        },
      ],
    });
  }

  if (project) {
    const items: SettingsNavItem[] = [
      {
        id: 'general',
        label: 'General',
        href: projectSettingsHref(project.slug, 'general'),
        icon: FolderKanban,
      },
      {
        id: 'access',
        label: 'Access',
        href: projectSettingsHref(project.slug, 'access'),
        icon: UserRoundCog,
      },
      ...(mcpEnabled
        ? [
            {
              id: 'mcp',
              label: 'MCP',
              href: projectSettingsHref(project.slug, 'mcp'),
              icon: { href: '/icons/mcp.svg', mode: 'mask' as const },
            },
          ]
        : []),
    ];
    if (canDeleteProject) {
      items.push({
        id: 'danger',
        label: 'Danger zone',
        href: projectSettingsHref(project.slug, 'danger'),
        icon: Trash2,
        danger: true,
      });
    }
    groups.push({ id: 'project', label: 'Project', items });
  }

  for (const item of extensionItems) {
    const groupId = item.group ?? 'workspace';
    let group = groups.find((candidate) => candidate.id === groupId);
    if (!group) {
      group = { id: groupId, label: groupLabels[groupId], items: [] };
      groups.push(group);
    }
    group.items.push({ ...item, fullPage: item.fullPage ?? true });
  }

  return groups;
}

export function filterSettingsNavigation(
  groups: SettingsNavGroup[],
  query: string,
): SettingsNavGroup[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return groups;
  return groups
    .map((group) => {
      const groupMatches = group.label.toLowerCase().includes(normalized);
      return {
        ...group,
        items: groupMatches
          ? group.items
          : group.items.filter((item) => item.label.toLowerCase().includes(normalized)),
      };
    })
    .filter((group) => group.items.length > 0);
}

export function settingsNavigationLabel(
  groups: SettingsNavGroup[],
  pathname: string | null,
): string {
  for (const group of groups) {
    const item = group.items.find((candidate) => candidate.href === pathname);
    if (item) return `${group.label} · ${item.label}`;
  }
  return 'Settings';
}
