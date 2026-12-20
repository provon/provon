import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dispatch } from './dispatch.js';

/**
 * End-to-end glue for the installed per-turn recall triggers: the exact event
 * tokens the Claude/Cursor installers bake into `hook invoke` must route to the
 * recall layer and emit the host additionalContext contract.
 */
describe('dispatch per-turn memory recall', () => {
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
        new Response(JSON.stringify({ context: 'recall block for deploy' }), { status: 200 }),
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
    ['claude', 'userPromptSubmit', 'UserPromptSubmit', 'how do we deploy?'],
    ['cursor', 'beforeSubmitPrompt', 'UserPromptSubmit', 'deploy steps'],
  ])(
    'routes %s %s to recall and writes additionalContext',
    async (source, event, hookEventName, prompt) => {
      await dispatch([source, event], JSON.stringify({ prompt, cwd: '/repo' }));

      const memoryCall = fetchMock.mock.calls.find((call) =>
        String(call[0]).includes('/memories/context'),
      );
      expect(memoryCall).toBeDefined();
      const url = new URL(String(memoryCall![0]));
      expect(url.searchParams.get('layer')).toBe('recall');
      expect(url.searchParams.get('q')).toBe(prompt);

      const written = writeSpy.mock.calls.map((call) => String(call[0])).join('');
      const envelope = JSON.parse(written) as {
        hookSpecificOutput?: { hookEventName?: string; additionalContext?: string };
      };
      expect(envelope.hookSpecificOutput?.hookEventName).toBe(hookEventName);
      expect(envelope.hookSpecificOutput?.additionalContext).toBe('recall block for deploy');
    },
  );

  it('emits nothing when the recall endpoint returns no context', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ context: null }), { status: 200 }),
    );
    await dispatch(
      ['claude', 'userPromptSubmit'],
      JSON.stringify({ prompt: 'unrelated lunch menu' }),
    );
    const written = writeSpy.mock.calls.map((call) => String(call[0])).join('');
    expect(written.trim()).toBe('');
  });
});
