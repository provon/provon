import { describe, expect, it, vi } from 'vitest';
import type { SessionUser } from '@provon/tenancy/session-user';
import { WorkspaceSessionUserResolver } from './session-user-resolver.js';

function setup(authenticated: SessionUser | undefined) {
  const resolveUser = vi.fn(async () => authenticated);
  const resolver = new WorkspaceSessionUserResolver({ resolveUser });
  return { resolver, resolveUser };
}

describe('WorkspaceSessionUserResolver', () => {
  it('returns the session user with the membership graph materialized by the session provider', async () => {
    const authenticated: SessionUser = {
      id: 'user_1',
      email: 'first-run@example.com',
      name: 'First Run',
      image: null,
      canCreateOrganizations: true,
      organizations: [
        {
          id: 'org_1',
          slug: 'acme',
          name: 'Acme',
          kind: 'standard',
          role: 'OWNER',
          projects: [
            { id: 'project_1', slug: 'demo', name: 'Demo', role: 'OWNER', activatedAt: null },
          ],
        },
      ],
    };
    const { resolver, resolveUser } = setup(authenticated);

    const request = new Request('https://api.provon.dev/v1/workspace/provision', {
      method: 'POST',
      headers: { cookie: '__Secure-authjs.session-token=jwt' },
    });

    await expect(resolver.resolve(request)).resolves.toBe(authenticated);
    expect(resolveUser).toHaveBeenCalledOnce();
  });

  it('exposes no plan, entitlement or billing fields on the public session payload', async () => {
    const authenticated: SessionUser = {
      id: 'user_1',
      email: 'public@example.com',
      name: 'Public User',
      image: null,
      canCreateOrganizations: true,
      organizations: [],
    };
    const { resolver } = setup(authenticated);

    const request = new Request('https://api.provon.dev/v1/workspace', {
      headers: { cookie: '__Secure-authjs.session-token=jwt' },
    });

    const resolved = await resolver.resolve(request);
    expect(resolved).toBeDefined();
    expect(Object.keys(resolved as object).sort()).toEqual(
      expect.not.arrayContaining(['plan', 'billingEntitlements', 'entitlements', 'wallet']),
    );
  });

  it('ignores bearer credentials when no bearer session resolver is configured', async () => {
    const authenticated: SessionUser = {
      id: 'user_1',
      email: 'first-run@example.com',
      name: 'First Run',
      image: null,
      canCreateOrganizations: true,
      organizations: [],
    };
    const { resolver, resolveUser } = setup(authenticated);

    const request = new Request('https://api.provon.dev/v1/workspace/provision', {
      method: 'POST',
      headers: { authorization: 'Bearer project-api-key' },
    });

    await expect(resolver.resolve(request)).resolves.toBeUndefined();
    expect(resolveUser).not.toHaveBeenCalled();
  });

  it('resolves user-access bearer tokens to the workspace session identity', async () => {
    const bearerUser: SessionUser = {
      id: 'user_1',
      email: 'cli@example.com',
      name: 'CLI User',
      image: null,
      canCreateOrganizations: true,
      organizations: [],
    };
    const cookieResolveUser = vi.fn(async () => undefined);
    const bearerResolveUser = vi.fn(async () => bearerUser);
    const resolver = new WorkspaceSessionUserResolver(
      { resolveUser: cookieResolveUser },
      { resolveUser: bearerResolveUser },
    );

    const request = new Request('https://api.provon.dev/v1/projects/project_1/api-keys', {
      headers: { authorization: 'Bearer uat_provon_cli_token' },
    });

    await expect(resolver.resolve(request)).resolves.toBe(bearerUser);
    expect(cookieResolveUser).not.toHaveBeenCalled();
    expect(bearerResolveUser).toHaveBeenCalledOnce();
  });

  it('returns undefined when there is no authenticated browser session', async () => {
    const { resolver } = setup(undefined);

    const request = new Request('https://api.provon.dev/v1/workspace', {
      headers: { cookie: '' },
    });

    await expect(resolver.resolve(request)).resolves.toBeUndefined();
  });
});
