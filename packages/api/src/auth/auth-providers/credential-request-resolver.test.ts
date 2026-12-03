import type { RequestContext } from '@provon/auth/request-context';
import { describe, expect, it, vi } from 'vitest';
import { RequestCredentialAuthResolver } from './credential-request-resolver.js';

describe('RequestCredentialAuthResolver', () => {
  it('dispatches user access tokens without exposing them to the API key resolver', async () => {
    const apiKeys = { resolveSecretKey: vi.fn() };
    const userAccessTokens = {
      resolveAccessToken: vi.fn(async () => context('user')),
    };
    const resolver = new RequestCredentialAuthResolver(apiKeys as never, userAccessTokens);
    const runBackgroundTask = vi.fn();

    const result = await resolver.resolve(
      requestWithToken('uat_provon_user'),
      'project_1',
      runBackgroundTask,
    );

    expect(result.actor.type).toBe('user');
    expect(userAccessTokens.resolveAccessToken).toHaveBeenCalledWith(
      'uat_provon_user',
      'project_1',
      runBackgroundTask,
    );
    expect(apiKeys.resolveSecretKey).not.toHaveBeenCalled();
  });

  it('dispatches project API keys with background usage tracking', async () => {
    const apiKeys = {
      resolveSecretKey: vi.fn(async () => context('api_key')),
    };
    const userAccessTokens = { resolveAccessToken: vi.fn() };
    const resolver = new RequestCredentialAuthResolver(apiKeys, userAccessTokens as never);
    const runBackgroundTask = vi.fn();

    const result = await resolver.resolve(
      requestWithToken('sk_provon_project'),
      'project_1',
      runBackgroundTask,
    );

    expect(result.actor.type).toBe('api_key');
    expect(apiKeys.resolveSecretKey).toHaveBeenCalledWith(
      'sk_provon_project',
      'project_1',
      runBackgroundTask,
    );
    expect(userAccessTokens.resolveAccessToken).not.toHaveBeenCalled();
  });
});

function requestWithToken(token: string): Request {
  return new Request('https://provon.test/v1/projects/project_1/traces', {
    headers: { authorization: `Bearer ${token}` },
  });
}

function context(type: 'user' | 'api_key'): RequestContext {
  return {
    organizationId: 'org_1',
    projectId: 'project_1',
    actor: { type },
  };
}
