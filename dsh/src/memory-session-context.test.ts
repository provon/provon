import { describe, expect, it, vi } from 'vitest';
import type { MemoryDocumentEntry } from '@provon/memory';
import {
  SessionMemoryContext,
  extractPreStepQuery,
  preStepCwd,
  preStepSessionId,
} from './memory-session-context.js';
import type { AgentPreStepPayload } from './dsh-types.js';

function docEntry(overrides: Partial<MemoryDocumentEntry> = {}): MemoryDocumentEntry {
  return {
    id: 'mmem_test',
    fingerprint: 'fp-test',
    kind: 'project_convention',
    content: 'Always run pnpm test before committing.',
    topics: [],
    confidence: 0.9,
    updatedAt: 1,
    source: null,
    anchorFingerprint: null,
    ...overrides,
  };
}

describe('preStepSessionId', () => {
  it('prefers agent.session.id and falls back to agent.id', () => {
    expect(preStepSessionId({ agent: { id: 'a', session: { id: 's1' } } })).toBe('s1');
    expect(preStepSessionId({ agent: { id: 'a1' } })).toBe('a1');
    expect(preStepSessionId({})).toBeUndefined();
  });
});

describe('preStepCwd', () => {
  it('reads a direct cwd then session header cwd', () => {
    expect(preStepCwd({ cwd: '/repo' })).toBe('/repo');
    expect(preStepCwd({ agent: { session: { header: { cwd: '/other' } } } })).toBe('/other');
    expect(preStepCwd({})).toBeUndefined();
  });
});

describe('extractPreStepQuery', () => {
  it('extracts the last user string message and ignores tool/assistant turns', () => {
    const payload = {
      messages: [
        { role: 'user', content: 'first question' },
        { role: 'assistant', content: 'answer' },
        { role: 'tool', content: '{"ok":true}' },
        { role: 'user', content: 'how do we deploy?' },
      ],
    } satisfies AgentPreStepPayload;
    expect(extractPreStepQuery(payload)).toBe('how do we deploy?');
  });

  it('reads OpenAI-style content part arrays', () => {
    const payload = {
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'check the' },
            { type: 'input_text', text: 'build logs' },
          ],
        },
      ],
    };
    expect(extractPreStepQuery(payload)).toContain('check the');
    expect(extractPreStepQuery(payload)).toContain('build logs');
  });

  it('returns undefined when there is no user text', () => {
    expect(extractPreStepQuery({ messages: [{ role: 'tool', content: 'x' }] })).toBeUndefined();
    expect(extractPreStepQuery({ messages: [] })).toBeUndefined();
  });
});

describe('SessionMemoryContext baseline', () => {
  it('freezes the baseline on first warm and never reloads the session', async () => {
    const load = vi.fn(async () => [docEntry({ content: 'baseline statement one.' })]);
    const context = new SessionMemoryContext(load);
    await context.warm('s1');
    expect(context.baselineTextFor('s1')).toContain('baseline statement one.');

    load.mockResolvedValue([docEntry({ content: 'changed later statement.' })]);
    await context.warm('s1');
    expect(context.baselineTextFor('s1')).toContain('baseline statement one.');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('stores empty baseline for a missing file and never rejects', async () => {
    const context = new SessionMemoryContext(async () => []);
    await expect(context.warm('s2')).resolves.toBeUndefined();
    expect(context.baselineTextFor('s2')).toBe('');
  });

  it('survives loader errors and yields empty text', async () => {
    const context = new SessionMemoryContext(async () => {
      throw new Error('disk gone');
    });
    await context.warm('s3');
    expect(context.baselineTextFor('s3')).toBe('');
  });

  it('clears a session on forget and all on dispose', async () => {
    const context = new SessionMemoryContext(async () => [docEntry()]);
    await context.warm('s1');
    await context.warm('s2');
    context.forgetSession('s1');
    expect(context.baselineTextFor('s1')).toBe('');
    expect(context.baselineTextFor('s2')).toContain('pnpm test');
    context.dispose();
    expect(context.baselineTextFor('s2')).toBe('');
  });
});

describe('SessionMemoryContext recall', () => {
  function overflowingEntries(): MemoryDocumentEntry[] {
    const fillers = Array.from({ length: 30 }, (_, index) =>
      docEntry({
        id: `mmem_fill_${index}`,
        fingerprint: `fp-fill-${index}`,
        content: `Stable filler convention number ${index} ${'z'.repeat(220)}`,
      }),
    );
    const target = docEntry({
      id: 'mmem_k8s',
      fingerprint: 'fp-k8s',
      title: undefined,
      content: 'Our kubernetes deployment uses a rolling rollout strategy.',
    });
    return [...fillers, target];
  }

  it('computes query-ranked recall after pre-step and excludes baseline entries', async () => {
    const context = new SessionMemoryContext(async () => overflowingEntries());
    const payload = {
      agent: { session: { id: 's9' } },
      messages: [{ role: 'user', content: 'how does the kubernetes deployment rollout work?' }],
    } satisfies AgentPreStepPayload;
    const next = vi.fn(async () => ({ kind: 'enter', messages: [] }));

    await context.handlePreStep(payload, next);

    expect(next).toHaveBeenCalledOnce();
    expect(context.baselineTextFor('s9')).toContain('Stable filler convention');
    const recall = context.recallTextFor('s9');
    expect(recall).toContain('kubernetes deployment');
    expect(recall).not.toContain('Stable filler convention');
  });

  it('keeps recall dynamic across turns while baseline stays frozen', async () => {
    const entries = overflowingEntries();
    const context = new SessionMemoryContext(async () => entries);
    await context.warm('s10');

    context.updateRecall('s10', {
      messages: [{ role: 'user', content: 'kubernetes rollout details' }],
    });
    expect(context.recallTextFor('s10')).toContain('kubernetes');

    context.updateRecall('s10', { messages: [{ role: 'user', content: 'unrelated lunch menu' }] });
    expect(context.recallTextFor('s10')).toBe('');
  });

  it('clears recall when the payload has no user query', async () => {
    const context = new SessionMemoryContext(async () => [docEntry()]);
    await context.warm('s11');
    context.updateRecall('s11', { messages: [] });
    expect(context.recallTextFor('s11')).toBe('');
  });
});
