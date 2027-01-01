export type SettingsScope = 'account' | 'organization' | 'project';

export type AccountSettingsSection = 'profile' | 'security';
export type OrganizationSettingsSection =
  | 'general'
  | 'members'
  | 'providers'
  | 'devices'
  | 'api-keys'
  | 'models'
  | 'rules'
  | 'memories';
export type ProjectSettingsSection = 'general' | 'access' | 'mcp' | 'danger';

export type SettingsSection =
  | AccountSettingsSection
  | OrganizationSettingsSection
  | ProjectSettingsSection;

export type AccountSettingsRoute = {
  scope: 'account';
  section: AccountSettingsSection;
};

export type OrganizationSettingsRoute = {
  scope: 'organization';
  organizationId: string;
  section: OrganizationSettingsSection;
};

/** Organization section contributed by a host through `$workbench/settings-extension`. */
export type OrganizationSettingsExtensionRoute = {
  scope: 'organization';
  organizationId: string;
  section: string;
  extension: true;
};

export type ProjectSettingsRoute = {
  scope: 'project';
  projectId: string;
  section: ProjectSettingsSection;
};

export type SettingsRoute =
  | AccountSettingsRoute
  | OrganizationSettingsRoute
  | OrganizationSettingsExtensionRoute
  | ProjectSettingsRoute;

export const defaultSettingsRoute: AccountSettingsRoute = {
  scope: 'account',
  section: 'profile',
};

export function parseSettingsPath(
  pathname: string,
  extensionSections: readonly string[] = [],
): SettingsRoute | null {
  const segments = splitSettingsPath(pathname);
  if (!segments || segments[0] !== 'settings') return null;

  if (segments.length === 1) return defaultSettingsRoute;

  if (segments[1] === 'account') {
    const section = segments[2];
    if (section === undefined) return defaultSettingsRoute;
    if (section === 'profile' || section === 'security') {
      return { scope: 'account', section };
    }
    return null;
  }

  if (segments[1] === 'organizations' && segments[2]) {
    const section = segments[3];
    if (
      section === 'general' ||
      section === 'members' ||
      section === 'providers' ||
      section === 'devices' ||
      section === 'api-keys' ||
      section === 'models' ||
      section === 'rules' ||
      section === 'memories'
    ) {
      return { scope: 'organization', organizationId: segments[2], section };
    }
    if (section && extensionSections.includes(section)) {
      return {
        scope: 'organization',
        organizationId: segments[2],
        section,
        extension: true,
      };
    }
    return null;
  }

  if (segments[1] === 'projects' && segments[2]) {
    const section = segments[3];
    if (
      section === 'general' ||
      section === 'access' ||
      section === 'mcp' ||
      section === 'danger'
    ) {
      return { scope: 'project', projectId: segments[2], section };
    }
    return null;
  }

  return null;
}

export function settingsHref(route: SettingsRoute): string {
  switch (route.scope) {
    case 'account':
      return `/settings/account/${route.section}`;
    case 'organization':
      return `/settings/organizations/${encodeURIComponent(route.organizationId)}/${route.section}`;
    case 'project':
      return `/settings/projects/${encodeURIComponent(route.projectId)}/${route.section}`;
  }
}

export function accountSettingsHref(section: AccountSettingsSection = 'profile'): string {
  return settingsHref({ scope: 'account', section });
}

export function organizationSettingsHref(
  organizationId: string,
  section: OrganizationSettingsSection = 'general',
): string {
  return settingsHref({ scope: 'organization', organizationId, section });
}

/** Canonical URL for a host-contributed organization settings section. */
export function organizationExtensionSettingsHref(organizationId: string, section: string): string {
  return settingsHref({ scope: 'organization', organizationId, section, extension: true });
}

export function projectSettingsHref(
  projectId: string,
  section: ProjectSettingsSection = 'general',
): string {
  return settingsHref({ scope: 'project', projectId, section });
}

export function defaultSettingsSection(scope: SettingsScope): SettingsSection {
  switch (scope) {
    case 'account':
      return 'profile';
    case 'organization':
      return 'general';
    case 'project':
      return 'general';
  }
}

export function settingsRouteKey(route: SettingsRoute): string {
  switch (route.scope) {
    case 'account':
      return `account:${route.section}`;
    case 'organization':
      return `organization:${route.organizationId}:${route.section}`;
    case 'project':
      return `project:${route.projectId}:${route.section}`;
  }
}

function splitSettingsPath(pathname: string): string[] | null {
  try {
    return pathname
      .split('/')
      .filter(Boolean)
      .map((segment) => decodeURIComponent(segment));
  } catch {
    return null;
  }
}
