import type { IconSource } from '$lib/components/ui/icon/icon-source';

/**
 * Navigation model shared by the workbench shell views.
 *
 * The same model is rendered in two navigation layouts: the top-bar app
 * launcher grid and the persistent sidebar. These types describe the model
 * only; they carry no Svelte or persistence concerns.
 */

export type NavIcon = IconSource;

export type RouteMatchMode = 'exact' | 'prefix';
export type RouteMatcher = RouteMatchMode | ((pathname: string) => boolean);

export type BreadcrumbSection = {
  label: string;
  breadcrumbLabel?: string;
  href?: string;
  icon?: NavIcon;
  match?: RouteMatcher;
};

export type NavItem = BreadcrumbSection & {
  id: string;
  href: string;
  icon: NavIcon;
  /** Optional one-line explanation surfaced in menus and tooltips. */
  description?: string;
};

/** Prominent action pinned above the sidebar navigation list. */
export type SidebarPrimaryAction = {
  href: string;
  label: string;
  icon: NavIcon;
};

export type SettingsMenuGroupId = 'account' | 'workspace' | 'project';

export type SettingsMenuItem = {
  id: string;
  label: string;
  href: string;
  icon: NavIcon;
  /** Opens the settings overlay instead of navigating to a resource page. */
  settings?: boolean;
  /** Keyboard shortcut hint rendered on the item that the shortcut actually triggers. */
  shortcut?: string;
  /** Grouping used when the settings overlay renders host extension items. */
  group?: SettingsMenuGroupId;
  /** Extension pages keep their own full-page frame instead of the overlay. */
  fullPage?: boolean;
};

export type SettingsMenuGroup = {
  id: string;
  items: SettingsMenuItem[];
};
