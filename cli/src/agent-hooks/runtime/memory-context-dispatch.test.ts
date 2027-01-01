import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dispatch } from './dispatch.js';

/**
 * End-to-end glue for the installed session-start context triggers: the exact
 * SessionStart event tokens the Claude/Codex/Cursor installers bake into
 * `hook invoke` must fetch project memory and guide rules and emit the host
 * additionalContext contract.
 */
describe('dispatch session-start context', () => {
  let writeSpy: ReturnType<typeof vi.spyOn>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubEnv(
      'PROVON_TASK_TRACE_CONFIG',
      JSON.stringify({
        project_id: 'proj_1',
        api_key: 'sk_test',
        api_url: 'https://api.example.test',
        memory_mode: 'inject',
      }),
    );
    vi.stubEnv('PROVON_TRACE_SYNC', '1');
    fetchMock = vi.fn(async (request: RequestInfo | URL) => {
      const url = String(request);
      if (url.includes('/memories/context')) {
        return new Response(JSON.stringify({ context: 'project memory block' }), { status: 200 });
      }
      if (url.includes('/guides/context')) {
        return new Response(JSON.stringify({ context: 'project guide rules block' }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((
      chunk: unknown,
      cb?: unknown,
    ) => {
      if (typeof cb === 'function') (cb as () => void)();
      return true;
    }) as never);
  });

  afterEach(() => {
    writeSpy.mockRestore();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each([
    ['claude', 'sessionStart'],
    ['codex', 'sessionStart'],
    ['cursor', 'sessionStart'],
  ])(
    'routes %s %s to memory and guide context and writes additionalContext',
    async (source, event) => {
      await dispatch([source, event], JSON.stringify({ cwd: '/repo' }));

      const memoryCall = fetchMock.mock.calls.find((call) =>
        String(call[0]).includes('/memories/context'),
      );
      expect(memoryCall).toBeDefined();
      const url = new URL(String(memoryCall![0]));
      expect(url.searchParams.get('q')).toBeNull();
      const guideCall = fetchMock.mock.calls.find((call) =>
        String(call[0]).includes('/guides/context'),
      );
      expect(guideCall).toBeDefined();

      const written = writeSpy.mock.calls.map((call) => String(call[0])).join('');
      const envelope = JSON.parse(written) as {
        hookSpecificOutput?: { hookEventName?: string; additionalContext?: string };
      };
      expect(envelope.hookSpecificOutput?.hookEventName).toBe('SessionStart');
      expect(envelope.hookSpecificOutput?.additionalContext).toBe(
        'project memory block\n\nproject guide rules block',
      );
    },
  );

  it('injects memory and guide context for dispatched tasks using the task trace config', async () => {
    vi.stubEnv(
      'PROVON_TASK_TRACE_CONFIG',
      JSON.stringify({
        project_id: 'proj_1',
        api_key: 'sk_task',
        api_url: 'https://api.example.test',
        guard_fail_mode: 'open',
        memory_mode: 'inject',
      }),
    );
    await dispatch(['claude', 'sessionStart'], JSON.stringify({ cwd: '/repo' }));

    const memoryCall = fetchMock.mock.calls.find((call) =>
      String(call[0]).includes('/memories/context'),
    );
    expect(memoryCall).toBeDefined();
    expect((memoryCall![1] as RequestInit).headers).toMatchObject({
      authorization: 'Bearer sk_task',
    });
    const written = writeSpy.mock.calls.map((call) => String(call[0])).join('');
    expect(written).toContain('project memory block');
    expect(written).toContain('project guide rules block');
  });

  it('injects organization guide rules when the connection has no task project', async () => {
    vi.stubEnv('PROVON_TASK_TRACE_CONFIG', undefined);
    vi.stubEnv(
      'PROVON_TRACE_CONFIG',
      JSON.stringify({
        api_key: 'sk_test',
        api_url: 'https://api.example.test',
      }),
    );
    await dispatch(['claude', 'sessionStart'], JSON.stringify({ cwd: '/repo' }));

    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('/memories/context'))).toBe(
      false,
    );
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain(
      'https://api.example.test/v1/guides/context',
    );
    const written = writeSpy.mock.calls.map((call) => String(call[0])).join('');
    expect(written).toContain('project guide rules block');
    expect(written).not.toContain('project memory block');
  });

  it('does not fetch context on prompt submit events', async () => {
    await dispatch(['claude', 'userPromptSubmit'], JSON.stringify({ prompt: 'hello' }));
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('/memories/context'))).toBe(
      false,
    );
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('/guides/context'))).toBe(
      false,
    );
    const written = writeSpy.mock.calls.map((call) => String(call[0])).join('');
    expect(written.trim()).toBe('');
  });

  it('emits nothing when both context endpoints return no context', async () => {
    fetchMock.mockImplementation(async (request: RequestInfo | URL) => {
      const url = String(request);
      if (url.includes('/memories/context') || url.includes('/guides/context')) {
        return new Response(JSON.stringify({ context: null }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });
    await dispatch(['claude', 'sessionStart'], JSON.stringify({ cwd: '/repo' }));
    const written = writeSpy.mock.calls.map((call) => String(call[0])).join('');
    expect(written.trim()).toBe('');
  });
});
