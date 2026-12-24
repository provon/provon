import { describe, expect, it, vi } from 'vitest';
import { load } from './page';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const parent = async () => ({ session: { user: { id: 'user_1' } } });

function invokeLoad(
  fetch: typeof fetch,
  url = 'https://app/onboarding?step=rule&project=project_1',
) {
  return load({
    fetch,
    parent,
    params: {},
    url: new URL(url),
    route: { id: '/onboarding', optional: [] },
    depends: () => {},
    parentRouteIds: [],
  } as Parameters<typeof load>[0]);
}

const rulesDocument = {
  guardrails: {
    settings: { mode: 'enforce' },
    rules: [],
  },
  diagnosis: { rules: [] },
  memory: { rules: [] },
};

function workspaceFetch(rules: unknown = rulesDocument) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/workspace-initialization')) {
      return jsonResponse({
        organizationNamePlaceholder: 'Org',
        projectNamePlaceholder: 'Project',
      });
    }
    if (url.endsWith('/workspace')) {
      return jsonResponse({
        projects: [
          {
            id: 'project_1',
            slug: 'acme',
            name: 'Acme',
            organizationId: 'org_1',
            activatedAt: null,
          },
        ],
        organizations: [{ id: 'org_1', slug: 'team', name: 'Real Team', role: 'OWNER' }],
      });
    }
    if (url.includes('/rules')) return jsonResponse(rules);
    return new Response('not found', { status: 404 });
  }) as unknown as typeof fetch;
}

describe('onboarding rule stage route data', () => {
  it('loads the unified rules document and passes guardrails as route-owned data', async () => {
    const calls: string[] = [];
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
      if (url.includes('/rules')) return jsonResponse(rulesDocument);
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const data = (await invokeLoad(fetch)) as Awaited<ReturnType<typeof load>> & {
      stage: string;
      initialGuardrails: unknown;
      initialLoadError: string | null;
    };

    expect(data.stage).toBe('rule');
    expect(data.initialGuardrails).toEqual(rulesDocument.guardrails);
    expect(data.initialLoadError).toBeNull();
    expect(calls.some((url) => url.includes('/projects/project_1/rules'))).toBe(true);
  });

  it('marks the rules load as failed instead of throwing the whole step', async () => {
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
      if (url.includes('/rules')) return jsonResponse({ error: 'boom' }, 500);
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const data = (await invokeLoad(fetch)) as Awaited<ReturnType<typeof load>> & {
      initialGuardrails: null;
      initialLoadError: string;
    };

    expect(data.stage).toBe('rule');
    expect(data.initialGuardrails).toBeNull();
    expect(data.initialLoadError).toContain('Could not load');
  });

  it('sends a retired discover link to the project workspace', async () => {
    await expect(
      invokeLoad(workspaceFetch(), 'https://app/onboarding?step=discover&project=project_1'),
    ).rejects.toMatchObject({ status: 303, location: '/projects/acme/dashboard' });
  });
});

describe('onboarding workspace stage route data', () => {
  it('prefills the existing organization and project names when returning to rename', async () => {
    const data = (await invokeLoad(
      workspaceFetch(),
      'https://app/onboarding?step=workspace&project=acme',
    )) as Awaited<ReturnType<typeof load>> & {
      stage: string;
      organizationName: string;
      projectName: string;
    };

    expect(data.stage).toBe('workspace');
    expect(data.organizationName).toBe('Real Team');
    expect(data.projectName).toBe('Acme');
  });
});
