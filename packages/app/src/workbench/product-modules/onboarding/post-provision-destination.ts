import type { WorkspaceProject } from '@provon/api/workbench/api-types';

/**
 * Substitute the `{organizationId}` placeholder in a post-provision redirect
 * template. The hosting product module (e.g. SaaS billing-console) supplies an
 * opaque same-origin path; the onboarding module never interprets it beyond
 * this single substitution.
 *
 * Returns the default connect-step href when no template is provided, when the
 * template lacks the placeholder, or when the template is not a safe internal
 * path. The internal-path guard is defense-in-depth: the onboarding server
 * load already runs the value through `normalizeInternalAuthCallbackPath`, which
 * rejects external origins, protocol-relative URLs and backslash tricks. The
 * pure resolver independently refuses those shapes so a direct caller can
 * never bounce a freshly-provisioned organization off-site.
 */
export function resolvePostProvisionDestination(
  template: string | null | undefined,
  project: Pick<WorkspaceProject, 'organizationId' | 'slug'>,
  defaultDestination: string,
): string {
  if (!template || !template.includes('{organizationId}')) return defaultDestination;
  if (!isInternalPath(template)) return defaultDestination;
  return template.replaceAll('{organizationId}', encodeURIComponent(project.organizationId));
}

/**
 * True only for a same-origin absolute path that cannot be turned into an
 * off-site redirect. Mirrors the origin check in `normalizeInternalAuthCallbackPath`
 * without depending on the auth package, so this helper stays leaf-pure.
 */
function isInternalPath(value: string): boolean {
  if (!value.startsWith('/')) return false;
  // A leading double slash is protocol-relative ("//evil.com/..."); a leading
  // slash followed by a backslash is the classic "/\evil.com" bypass.
  if (value.startsWith('//') || value.startsWith('/\\')) return false;
  return true;
}
