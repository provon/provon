import { describe, expect, it } from 'vitest';
import { resolvePostProvisionDestination } from './post-provision-destination';

const project = { organizationId: 'org_new_123', slug: 'new-project' };
const defaultDest = '/onboarding?step=connect&project=new-project';

describe('resolvePostProvisionDestination', () => {
  it('returns the default connect-step href when no template is provided', () => {
    expect(resolvePostProvisionDestination(null, project, defaultDest)).toBe(defaultDest);
    expect(resolvePostProvisionDestination(undefined, project, defaultDest)).toBe(defaultDest);
    expect(resolvePostProvisionDestination('', project, defaultDest)).toBe(defaultDest);
  });

  it('returns the default when a template lacks the {organizationId} placeholder', () => {
    // A same-origin path without the placeholder is treated as a static URL
    // we do not understand; fall through to the default tour rather than
    // navigating somewhere that might not expect a freshly-provisioned org.
    expect(resolvePostProvisionDestination('/some/static/path', project, defaultDest)).toBe(
      defaultDest,
    );
  });

  it('substitutes the placeholder with the new organization id', () => {
    const template = '/organizations/{organizationId}/billing?plan=saas%3Apro';
    expect(resolvePostProvisionDestination(template, project, defaultDest)).toBe(
      '/organizations/org_new_123/billing?plan=saas%3Apro',
    );
  });

  it('encodes the organization id when it contains reserved characters', () => {
    const weird = { organizationId: 'org/slash space', slug: 'p' };
    const template = '/organizations/{organizationId}/billing';
    expect(resolvePostProvisionDestination(template, weird, defaultDest)).toBe(
      '/organizations/org%2Fslash%20space/billing',
    );
  });

  it('refuses off-site templates even when they carry the placeholder', () => {
    // Defense-in-depth: the server load already validates the value, but the
    // pure resolver must not bounce a freshly-provisioned org off-site.
    expect(
      resolvePostProvisionDestination(
        'https://evil.com/{organizationId}/billing',
        project,
        defaultDest,
      ),
    ).toBe(defaultDest);
    expect(
      resolvePostProvisionDestination('//evil.com/{organizationId}/billing', project, defaultDest),
    ).toBe(defaultDest);
    expect(
      resolvePostProvisionDestination('/\\evil.com/{organizationId}/billing', project, defaultDest),
    ).toBe(defaultDest);
    expect(
      resolvePostProvisionDestination(
        'javascript:alert(1)//{organizationId}',
        project,
        defaultDest,
      ),
    ).toBe(defaultDest);
  });
});
