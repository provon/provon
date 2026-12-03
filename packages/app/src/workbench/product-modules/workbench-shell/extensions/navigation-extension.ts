import type { BreadcrumbSection, SettingsMenuItem } from '../navigation-types';

/**
 * Neutral default for the `$workbench/navigation-extension` alias. The community
 * workbench renders no commercial entries; a private host supplies its own
 * implementation through the alias and keeps the public shell fork-free.
 *
 * The context carries only the neutral organization role and a path builder;
 * it never receives plan, entitlement, wallet, or billing identifiers.
 */
export interface NavigationExtensionContext {
  organizationRole?: string | null;
  organizationPath(path: string): string;
  /** Canonical settings URL under the same organization, for in-overlay sections. */
  organizationSettingsPath(path: string): string;
}

export interface NavigationExtension {
  settingsItems: SettingsMenuItem[];
  breadcrumbItems: BreadcrumbSection[];
}

export function buildNavigationExtension(
  _context: NavigationExtensionContext,
): NavigationExtension {
  return { settingsItems: [], breadcrumbItems: [] };
}
