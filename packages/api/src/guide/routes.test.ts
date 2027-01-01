import { describe, expect, it, vi } from 'vitest';
import { UnauthorizedError } from '@provon/auth/resolver';
import { createGuidesRoutes } from './routes.js';
import type { GuidesService } from './guides-service.js';

describe('Agent guides context', () => {
  it('uses the key organization and enforces guides:read without resolving a project', async () => {
    const getContext = vi.fn(async (organizationId: string) => ({
      guides: [],
      context: `Guides for ${organizationId}`,
      skill: null,
    }));
    const resolve = vi.fn();
    const app = createGuidesRoutes({
      guidesService: { getContext } as unknown as GuidesService,
      authResolver: {
        resolve,
        async resolveOrganization(request) {
          const key = request.headers.get('authorization');
          if (!key) throw new UnauthorizedError('missing API key');
          return {
            organizationId: 'org-from-key',
            actor: {
              type: 'api_key',
              apiKeyId: 'key-id',
              apiKeyScope: { type: 'organization', orgId: 'org-from-key' },
              apiKeyCapabilities: key === 'Bearer sk_guide' ? ['guides:read'] : [],
              accessState: 'active',
            },
          };
        },
      },
    });

    const response = await app.request('/v1/guides/context', {
      headers: { authorization: 'Bearer sk_guide' },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ context: 'Guides for org-from-key' });
    expect((await app.request('/v1/guides/context')).status).toBe(401);
    expect(
      (
        await app.request('/v1/guides/context', {
          headers: { authorization: 'Bearer sk_other' },
        })
      ).status,
    ).toBe(403);
    expect(resolve).not.toHaveBeenCalled();
    expect(getContext).toHaveBeenCalledExactlyOnceWith('org-from-key');
  });
});
