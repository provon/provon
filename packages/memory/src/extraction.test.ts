import { describe, expect, it } from 'vitest';
import { candidateIsGrounded, citationIsGrounded, parseMemoryExtraction } from './extraction.js';

const conversationId = 'conv_1';
const evidence =
  'User said: always run pnpm test before committing, and prefer the node server for local development.';

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'user_preference',
    content: 'The user wants pnpm test run before every commit.',
    confidence: 0.9,
    topics: ['testing'],
    citations: [{ conversationId, excerpt: 'always run pnpm test before committing' }],
    ...overrides,
  };
}

describe('parseMemoryExtraction', () => {
  it('accepts a well-formed object response', () => {
    const result = parseMemoryExtraction({ memories: [candidate()] }, { conversationId });
    expect(result.accepted).toHaveLength(1);
    expect(result.rejected).toHaveLength(0);
    expect(result.accepted[0]?.citations[0]?.conversationId).toBe(conversationId);
  });

  it('parses a fenced JSON string', () => {
    const raw =
      '```json\n{"candidates":[{"kind":"workflow","content":"remember the deploy workflow steps","confidence":0.7,"citations":[{"excerpt":"run pnpm test"}]}]}\n```';
    const result = parseMemoryExtraction(raw, { conversationId });
    expect(result.accepted).toHaveLength(1);
  });

  it('rejects candidates without grounded citations or allowed kind', () => {
    const result = parseMemoryExtraction(
      {
        memories: [
          candidate({ citations: [] }),
          candidate({ kind: 'not_a_kind' }),
          candidate({ citations: [{ evidenceRef: 'm1' }] }),
        ],
      },
      { conversationId, allowedKinds: ['project_convention'] },
    );
    expect(result.accepted).toHaveLength(0);
    expect(result.rejected.length).toBeGreaterThanOrEqual(2);
  });

  it('enforces the candidate cap', () => {
    const many = Array.from({ length: 5 }, () => candidate());
    const result = parseMemoryExtraction({ memories: many }, { conversationId, maxCandidates: 2 });
    expect(result.accepted).toHaveLength(2);
  });

  it('returns a structured rejection for non-JSON', () => {
    const result = parseMemoryExtraction('not json', { conversationId });
    expect(result.accepted).toHaveLength(0);
    expect(result.rejected[0]?.index).toBe(-1);
  });
});

describe('citation grounding', () => {
  it('grounds exact and lightly paraphrased excerpts', () => {
    expect(
      citationIsGrounded(
        { conversationId, excerpt: 'always run pnpm test before committing' },
        evidence,
      ),
    ).toBe(true);
    expect(
      citationIsGrounded(
        { conversationId, excerpt: 'prefer the node server for local development' },
        evidence,
      ),
    ).toBe(true);
  });

  it('rejects unrelated excerpts', () => {
    expect(
      citationIsGrounded({ conversationId, excerpt: 'deploy to kubernetes nightly' }, evidence),
    ).toBe(false);
  });

  it('requires an evidenceRef to match a rendered event id', () => {
    const citation = { conversationId, evidenceRef: 'msg_9' };
    expect(citationIsGrounded(citation, evidence)).toBe(false);
    expect(citationIsGrounded(citation, evidence, new Set(['msg_8']))).toBe(false);
    expect(citationIsGrounded(citation, evidence, new Set(['msg_9']))).toBe(true);
  });

  it('checks candidate grounding across citations', () => {
    const grounded = parseMemoryExtraction({ memories: [candidate()] }, { conversationId });
    expect(candidateIsGrounded(grounded.accepted[0]!, evidence)).toBe(true);
  });
});

describe('secret screening', () => {
  it('rejects a candidate whose statement contains a credential', () => {
    const result = parseMemoryExtraction(
      {
        memories: [
          {
            kind: 'environment_fact',
            content: 'Staging gateway key: ghp_abcdefghijklmnopqrstuvwxyz0123456789',
            confidence: 0.95,
            citations: [{ excerpt: 'gateway key ghp_abcdefghijklmnopqrstuvwxyz0123456789' }],
          },
        ],
      },
      { conversationId },
    );
    expect(result.accepted).toHaveLength(0);
    expect(result.rejected[0]?.reasons).toContain('content looks like a secret');
  });
});
