import { describe, expect, it, vi } from 'vitest';
import { latestUserPrompt, MemoryContextCache, preStepSessionId } from './memory-injection.js';
import type { AgentPreStepDecision, AgentPreStepPayload } from './dsh-types.js';

describe('latestUserPrompt', () => {
  it('reads the last user text from block content', () => {
    const messages = [
      { role: 'user', content: [{ type: 'text', text: 'first question' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'answer' }] },
      { role: 'user', content: [{ type: 'text', text: 'second question' }] },
    ];
    expect(latestUserPrompt(messages)).toBe('second question');
  });

  it('accepts plain string content and ignores non-text blocks', () => {
    const messages = [
      { role: 'user', content: 'plain prompt' },
      { role: 'user', content: [{ type: 'image', text: 'ignored' }] },
    ];
    expect(latestUserPrompt(messages)).toBe('plain prompt');
  });

  it('skips synthetic runtime-context messages', () => {
    const messages = [
      {
        role: 'user',
        content: [{ type: 'text', text: '<system-reminder>memory</system-reminder>' }],
        source: { kind: 'runtime-context' },
      },
      { role: 'user', content: [{ type: 'text', text: 'real goal' }] },
    ];
    expect(latestUserPrompt(messages)).toBe('real goal');
  });

  it('truncates overlong prompts and returns empty for non-messages', () => {
    expect(latestUserPrompt(null)).toBe('');
    expect(latestUserPrompt([{ role: 'user', content: 'x'.repeat(300) }])).toHaveLength(200);
  });
});

describe('preStepSessionId', () => {
  it('prefers agent.session.id and falls back to agent.id', () => {
    expect(preStepSessionId({ agent: { id: 'a1', session: { id: 's1' } } })).toBe('s1');
    expect(preStepSessionId({ agent: { id: 'a1' } })).toBe('a1');
    expect(preStepSessionId({})).toBeUndefined();
  });
});

describe('MemoryContextCache', () => {
  it('returns empty text before warming and caches the fetched block', async () => {
    const fetcher = vi.fn(async () => 'Relevant project memories: - [user_preference] use pnpm');
    const cache = new MemoryContextCache(fetcher);
    expect(cache.textFor('s1')).toBe('');

    await cache.warm('s1', 'what package manager?');
    expect(fetcher).toHaveBeenCalledWith('what package manager?');
    expect(cache.textFor('s1')).toContain('pnpm');
  });

  it('shares one in-flight fetch per session and query', async () => {
    let resolveFetch: (value: string | null) => void = () => undefined;
    const fetcher = vi.fn(() => new Promise<string | null>((resolve) => (resolveFetch = resolve)));
    const cache = new MemoryContextCache(fetcher);
    const first = cache.warm('s1', 'q');
    const second = cache.warm('s1', 'q');
    expect(fetcher).toHaveBeenCalledTimes(1);
    resolveFetch('block');
    await Promise.all([first, second]);
    expect(cache.textFor('s1')).toBe('block');
  });

  it('never rejects when the fetcher fails', async () => {
    const cache = new MemoryContextCache(async () => {
      throw new Error('network down');
    });
    await expect(cache.warm('s1', 'q')).resolves.toBeUndefined();
    expect(cache.textFor('s1')).toBe('');
  });

  it('warms before the waterfall decision resolves', async () => {
    const cache = new MemoryContextCache(async () => 'memory block');
    const payload = {
      agent: { id: 'a', session: { id: 's9' } },
      messages: [{ role: 'user', content: [{ type: 'text', text: 'question' }] }],
    } satisfies AgentPreStepPayload;
    const next = vi.fn(
      async (): Promise<AgentPreStepDecision> => ({
        kind: 'enter',
        messages: payload.messages,
      }),
    );

    const decision = await cache.handlePreStep(payload, next);
    expect(decision.kind).toBe('enter');
    expect(next).toHaveBeenCalledOnce();
    expect(cache.textFor('s9')).toBe('memory block');
  });

  it('does not fetch without a user query', async () => {
    const fetcher = vi.fn(async () => 'block');
    const cache = new MemoryContextCache(fetcher);
    await cache.warm('s1', '   ');
    expect(fetcher).not.toHaveBeenCalled();
  });
});
