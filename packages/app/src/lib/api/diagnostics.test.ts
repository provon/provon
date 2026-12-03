import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from './client';
import { discoverLatestFindings, getDiagnosticRun, waitForDiagnosticRun } from './diagnostics';

const submission = {
  conversationId: 'conversation/a',
  runId: 'run',
  revision: 'revision',
  enabledRules: 1,
  runsCreated: 1,
};
const completed = {
  ...submission,
  status: 'completed',
  outcome: 'no_findings',
  findings: [],
  diagnostics: {},
  error: null,
};

afterEach(() => vi.useRealTimers());

describe('diagnostic submission and result client', () => {
  it('uses POST submission and a project-qualified exact-revision GET', async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    const client = new ApiClient({
      baseUrl: '/v1',
      projectId: 'project',
      fetch: async (url, init) => {
        calls.push({ url: String(url), method: init?.method });
        return Response.json(init?.method === 'POST' ? submission : completed);
      },
    });
    expect(await discoverLatestFindings(client)).toEqual(submission);
    expect(await getDiagnosticRun(client, submission.conversationId, submission.revision)).toEqual(
      completed,
    );
    expect(calls).toEqual([
      { url: '/v1/projects/project/diagnostics/findings/discover', method: 'POST' },
      {
        url: '/v1/projects/project/diagnostics/analysis-runs/conversation%2Fa?revision=revision',
        method: 'GET',
      },
    ]);
  });

  it('does not interpret pending as clean and returns only the completed result', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const client = new ApiClient({
      baseUrl: '/v1',
      projectId: 'project',
      fetch: async () =>
        Response.json(++calls === 1 ? { status: 'pending', outcome: null } : completed),
    });
    const waiting = waitForDiagnosticRun(client, submission);
    await vi.advanceTimersByTimeAsync(1500);
    expect(await waiting).toEqual(completed);
    expect(calls).toBe(2);
  });

  it('cancels waiting without posting another task', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => Response.json({ status: 'pending', outcome: null }));
    const client = new ApiClient({ baseUrl: '/v1', projectId: 'project', fetch });
    const controller = new AbortController();
    const waiting = waitForDiagnosticRun(client, submission, controller.signal);
    const rejected = expect(waiting).rejects.toBeDefined();
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await rejected;
    expect(fetch).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reports failure rather than presenting no findings', async () => {
    const client = new ApiClient({
      baseUrl: '/v1',
      projectId: 'project',
      fetch: async () => Response.json({ status: 'failed', error: 'provider unavailable' }),
    });
    await expect(waitForDiagnosticRun(client, submission)).rejects.toThrow('provider unavailable');
  });
});
