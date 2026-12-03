import { describe, expect, it, vi } from 'vitest';
import { UnauthorizedError, type AuthResolver } from '@provon/auth/resolver';
import type { WorkspaceSessionProvider } from './workspace-session-provider.js';
import {
  AuthenticationRouter,
  BearerTokenAuthResolver,
  CookieSessionAuthResolver,
} from './resolvers.js';

describe('authentication', () => {
  describe('CookieSessionAuthResolver', () => {
    it('resolves cookie sessions for the current request', async () => {
      const sessions = sessionProvider();
      const resolver = new CookieSessionAuthResolver(sessions);
      const request = new Request('https://provon.test/v1/projects/project_1/traces', {
        headers: { cookie: 'session=valid' },
      });

      const context = await resolver.resolve(request, 'project_1');

      expect(sessions.resolve).toHaveBeenCalledWith(request);
      expect(context.actor.type).toBe('user');
      expect(context.projectId).toBe('project_1');
    });
  });

  describe('BearerTokenAuthResolver', () => {
    it('rejects requests without a Bearer authorization header', async () => {
      const credentials: AuthResolver = {
        resolve: vi.fn(async () => ({
          organizationId: 'org_1',
          projectId: 'project_1',
          actor: { type: 'system', workspace: { organizations: [] } },
        })),
      };
      const resolver = new BearerTokenAuthResolver(credentials);
      const request = new Request('https://provon.test/v1/projects/project_1/traces');

      await expect(resolver.resolve(request, 'project_1')).rejects.toThrow(
        new UnauthorizedError('Bearer token required'),
      );
      expect(credentials.resolve).not.toHaveBeenCalled();
    });

    it('delegates Bearer requests to the credential resolver', async () => {
      const credentials: AuthResolver = {
        resolve: vi.fn(async () => ({
          organizationId: 'org_1',
          projectId: 'project_1',
          actor: { type: 'system', workspace: { organizations: [] } },
        })),
      };
      const resolver = new BearerTokenAuthResolver(credentials);
      const runBackgroundTask = vi.fn();
      const request = new Request('https://provon.test/v1/projects/project_1/traces', {
        headers: { authorization: 'Bearer token_1' },
      });

      const context = await resolver.resolve(request, 'project_1', runBackgroundTask);

      expect(context.actor.type).toBe('system');
      expect(credentials.resolve).toHaveBeenCalledWith(request, 'project_1', runBackgroundTask);
    });
  });

  describe('AuthenticationRouter', () => {
    it('uses API key authentication whenever a Bearer header is present', async () => {
      const apiKeys: AuthResolver = {
        resolve: vi.fn(async () => {
          throw new UnauthorizedError('invalid API key');
        }),
      };
      const sessions = sessionProvider();
      const resolver = new AuthenticationRouter(
        new BearerTokenAuthResolver(apiKeys),
        new CookieSessionAuthResolver(sessions),
      );
      const runBackgroundTask = vi.fn();
      const request = new Request('https://provon.test/v1/projects/project_1/traces', {
        headers: {
          authorization: 'Bearer invalid',
          cookie: 'session=valid',
        },
      });

      await expect(resolver.resolve(request, 'project_1', runBackgroundTask)).rejects.toThrow(
        'invalid API key',
      );
      expect(apiKeys.resolve).toHaveBeenCalledWith(request, 'project_1', runBackgroundTask);
      expect(sessions.resolve).not.toHaveBeenCalled();
    });

    it('falls back to cookie sessions when no Bearer header is present', async () => {
      const apiKeys: AuthResolver = {
        resolve: vi.fn(async () => {
          throw new UnauthorizedError('invalid API key');
        }),
      };
      const sessions = sessionProvider();
      const resolver = new AuthenticationRouter(
        new BearerTokenAuthResolver(apiKeys),
        new CookieSessionAuthResolver(sessions),
      );
      const request = new Request('https://provon.test/v1/projects/project_1/traces', {
        headers: { cookie: 'session=valid' },
      });

      const context = await resolver.resolve(request, 'project_1');

      expect(context.actor.type).toBe('user');
      expect(apiKeys.resolve).not.toHaveBeenCalled();
      expect(sessions.resolve).toHaveBeenCalledWith(request);
    });

    it('rejects Bearer requests when no credential resolver is configured', async () => {
      const sessions = sessionProvider();
      const resolver = new AuthenticationRouter(undefined, new CookieSessionAuthResolver(sessions));
      const request = new Request('https://provon.test/v1/projects/project_1/traces', {
        headers: { authorization: 'Bearer token_1' },
      });

      await expect(resolver.resolve(request, 'project_1')).rejects.toThrow(
        new UnauthorizedError('Bearer authentication is not configured'),
      );
    });
  });
});

function sessionProvider(): WorkspaceSessionProvider & {
  resolve: ReturnType<typeof vi.fn<WorkspaceSessionProvider['resolve']>>;
} {
  return {
    resolve: vi.fn(async () => ({
      expires: '2099-01-01T00:00:00.000Z',
      user: {
        id: 'user_1',
        email: 'user@example.com',
        canCreateOrganizations: true,
        organizations: [
          {
            id: 'org_1',
            name: 'Org',
            kind: 'standard',
            role: 'OWNER',
            currentCycleUsageState: 0,
            projects: [{ id: 'project_1', name: 'Project', role: 'OWNER', activatedAt: null }],
          },
        ],
      },
    })),
  } as never;
}
