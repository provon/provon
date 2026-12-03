import type { BreadcrumbSection, RouteMatchMode } from './navigation-types';

/** Pathname portion of an href, ignoring query, hash, and the leading origin. */
export function hrefPathname(href: string): string {
  const [pathAndSearch] = href.split('#', 2);
  const [pathname] = pathAndSearch.split('?', 2);
  return pathname || '/';
}

/**
 * Project routes are mounted under `/projects/:projectId`. Navigation matchers
 * and hrefs are expressed relative to that mount point, so strip the prefix
 * before comparing. The project root resolves to the dashboard.
 */
export function stripProjectPrefix(pathname: string): string {
  const segments = pathname.split('/');
  if (segments[1] !== 'projects' || !segments[2]) return pathname;
  const stripped = `/${segments.slice(3).join('/')}`;
  return stripped === '/' ? '/dashboard' : stripped.replace(/\/$/, '') || '/dashboard';
}

export function defaultMatchMode(href: string): RouteMatchMode {
  return href === '/' ? 'exact' : 'prefix';
}

export function matchesPath(pathname: string, href: string, matchMode: RouteMatchMode): boolean {
  const normalizedHref = href === '/' ? '/' : href.replace(/\/$/, '');
  if (matchMode === 'exact' || normalizedHref === '/') return pathname === normalizedHref;
  return pathname === normalizedHref || pathname.startsWith(`${normalizedHref}/`);
}

export type WorkspaceRouteScope = 'account' | 'organization' | 'project';

/** Settings outside a project must never inherit project navigation context. */
export function workspaceRouteScope(pathname: string): WorkspaceRouteScope {
  if (pathname === '/settings' || /^\/settings\/account(?:\/|$)/.test(pathname)) return 'account';
  if (/^\/settings\/organizations(?:\/|$)/.test(pathname)) return 'organization';
  if (/^\/settings\/projects(?:\/|$)/.test(pathname)) return 'project';
  if (/^\/account(?:\/|$)/.test(pathname)) return 'account';
  if (/^\/organizations\/[^/]+(?:\/|$)/.test(pathname)) return 'organization';
  return 'project';
}

/** Whether a navigation/breadcrumb section is active for the given pathname. */
export function matchesRouteSection(section: BreadcrumbSection, pathname: string): boolean {
  if (
    section.href &&
    workspaceRouteScope(hrefPathname(section.href)) !== workspaceRouteScope(pathname)
  ) {
    return false;
  }
  if (!section.href && workspaceRouteScope(pathname) !== 'project') return false;
  const workspacePathname = stripProjectPrefix(pathname);
  if (typeof section.match === 'function') return section.match(workspacePathname);
  if (!section.href) return false;
  const sectionPathname = stripProjectPrefix(hrefPathname(section.href));
  return matchesPath(
    workspacePathname,
    sectionPathname,
    section.match ?? defaultMatchMode(sectionPathname),
  );
}

/**
 * More specific (longer) routes win; exact matchers receive a bonus so they
 * outrank a prefix parent on the same path.
 */
export function routeSectionScore(section: BreadcrumbSection): number {
  const exactMatchBonus = section.match === 'exact' ? 1_000 : 0;
  return (section.href?.length ?? 0) + exactMatchBonus;
}

/** Return the most specific active section, or undefined when none match. */
export function selectActiveSection<T extends BreadcrumbSection>(
  sections: readonly T[],
  pathname: string,
): T | undefined {
  return sections
    .filter((section) => matchesRouteSection(section, pathname))
    .sort((a, b) => routeSectionScore(b) - routeSectionScore(a))[0];
}
