export const workspaceOrganizationRoutes = {
  home: (organizationId: string): string => organizationPath(organizationId),
} as const;

function organizationPath(organizationId: string): string {
  return `/organizations/${encodeURIComponent(organizationId)}`;
}
