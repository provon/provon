import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dispatch } from './dispatch.js';

/**
 * End-to-end glue for the installed session-start memory triggers: the exact
 * SessionStart event tokens the Claude/Cursor installers bake into `hook invoke`
 * must fetch the project context and emit the host additionalContext contract.
 */
describe('dispatch session-start memory context', () => {
  let writeSpy: ReturnType<typeof vi.spyOn>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubEnv(
      'PROVON_TRACE_CONFIG',
      JSON.stringify([
        {
          project_id: 'proj_1',
          api_key: 'sk_test',
          api_url: 'https://api.example.test',
          memory_mode: 'inject',
        },
      ]),
    );
    vi.stubEnv('PROVON_TRACE_SYNC', '1');
    fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ context: 'project memory block' }), { status: 200 }),
    );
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
    ['cursor', 'sessionStart'],
  ])('routes %s %s to memory context and writes additionalContext', async (source, event) => {
    await dispatch([source, event], JSON.stringify({ cwd: '/repo' }));

    const memoryCall = fetchMock.mock.calls.find((call) =>
      String(call[0]).includes('/memories/context'),
    );
    expect(memoryCall).toBeDefined();
    const url = new URL(String(memoryCall![0]));
    expect(url.searchParams.get('q')).toBeNull();

    const written = writeSpy.mock.calls.map((call) => String(call[0])).join('');
    const envelope = JSON.parse(written) as {
      hookSpecificOutput?: { hookEventName?: string; additionalContext?: string };
    };
    expect(envelope.hookSpecificOutput?.hookEventName).toBe('SessionStart');
    expect(envelope.hookSpecificOutput?.additionalContext).toBe('project memory block');
  });

  it('does not fetch memory context on prompt submit events', async () => {
    await dispatch(['claude', 'userPromptSubmit'], JSON.stringify({ prompt: 'hello' }));
    const memoryCall = fetchMock.mock.calls.find((call) =>
      String(call[0]).includes('/memories/context'),
    );
    expect(memoryCall).toBeUndefined();
    const written = writeSpy.mock.calls.map((call) => String(call[0])).join('');
    expect(written.trim()).toBe('');
  });

  it('emits nothing when the context endpoint returns no context', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ context: null }), { status: 200 }),
    );
    await dispatch(['claude', 'sessionStart'], JSON.stringify({ cwd: '/repo' }));
    const written = writeSpy.mock.calls.map((call) => String(call[0])).join('');
    expect(written.trim()).toBe('');
  });
});
