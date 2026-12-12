import { describe, expect, it, vi } from 'vitest';
import { load } from './page';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const parent = async () => ({ session: { user: { id: 'user_1' } } });

function invokeRuleLoad(fetch: typeof fetch, project = 'project_1') {
  return load({
    fetch,
    parent,
    params: {},
    url: new URL(`https://app/onboarding?step=rule&project=${project}`),
    route: { id: '/onboarding', optional: [] },
    depends: () => {},
    parentRouteIds: [],
  } as Parameters<typeof load>[0]);
}

describe('onboarding rule stage route data', () => {
  it('loads the guardrail profile and passes it as route-owned initial data', async () => {
    const calls: string[] = [];
    const profile = { schema: 'provon.guardrails/v1', mode: 'enforce', rules: [] };
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/workspace-initialization')) {
        return jsonResponse({
          organizationNamePlaceholder: 'Org',
          projectNamePlaceholder: 'Project',
        });
      }
      if (url.endsWith('/workspace')) {
        return jsonResponse({
          projects: [{ id: 'project_1', slug: 'acme', name: 'Acme' }],
          organizations: [],
        });
      }
      if (url.includes('/gateway/guardrails')) return jsonResponse(profile);
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const data = (await invokeRuleLoad(fetch)) as Awaited<ReturnType<typeof load>> & {
      stage: string;
      initialProfile: unknown;
      initialLoadError: string | null;
    };

    expect(data.stage).toBe('rule');
    expect(data.initialProfile).toEqual(profile);
    expect(data.initialLoadError).toBeNull();
    expect(calls.some((url) => url.includes('/projects/project_1/gateway/guardrails'))).toBe(true);
  });

  it('marks the profile load as failed instead of throwing the whole step', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/workspace-initialization')) {
        return jsonResponse({
          organizationNamePlaceholder: 'Org',
          projectNamePlaceholder: 'Project',
        });
      }
      if (url.endsWith('/workspace')) {
        return jsonResponse({
          projects: [{ id: 'project_1', slug: 'acme', name: 'Acme' }],
          organizations: [],
        });
      }
      if (url.includes('/gateway/guardrails')) return jsonResponse({ error: 'boom' }, 500);
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const data = (await invokeRuleLoad(fetch)) as Awaited<ReturnType<typeof load>> & {
      initialProfile: null;
      initialLoadError: string;
    };

    expect(data.stage).toBe('rule');
    expect(data.initialProfile).toBeNull();
    expect(data.initialLoadError).toContain('Could not load');
  });
});
