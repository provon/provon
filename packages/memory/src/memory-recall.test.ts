import { describe, expect, it } from 'vitest';
import {
  rankMemoriesForQuery,
  selectRecallMemories,
  tokenizeMemoryText,
  type MemoryRecallCandidate,
} from './memory-recall.js';

function memory(overrides: Partial<MemoryRecallCandidate> = {}): MemoryRecallCandidate {
  return {
    kind: 'project_convention',
    content: 'Always run pnpm test before committing.',
    topics: [],
    confidence: 0.9,
    updatedAt: 100,
    ...overrides,
  };
}

describe('tokenizeMemoryText', () => {
  it('keeps latin words and expands Han runs into unigrams and bigrams', () => {
    expect(tokenizeMemoryText('Run pnpm 构建步骤')).toContain('pnpm');
    expect(tokenizeMemoryText('构建步骤')).toEqual(
      expect.arrayContaining(['构', '建', '步', '骤', '构建', '建步', '步骤']),
    );
  });
});

describe('rankMemoriesForQuery', () => {
  it('ranks a title match above a body-only match', () => {
    const titleHit = memory({
      fingerprint: 't',
      title: 'Deployment',
      content: 'Ship the release.',
    });
    const bodyHit = memory({
      fingerprint: 'b',
      content: 'Deployment uses a blue-green rollout.',
    });
    const ranked = rankMemoriesForQuery([bodyHit, titleHit], 'deployment');
    expect(ranked.map((entry) => entry.item.fingerprint)).toEqual(['t', 'b']);
  });

  it('returns no candidates when the query has no discriminating term', () => {
    const candidates = [memory()];
    expect(rankMemoriesForQuery(candidates, 'how do I configure')).toHaveLength(0);
    expect(rankMemoriesForQuery(candidates, 'the a an')).toHaveLength(0);
  });

  it('returns no candidates for an unrelated query', () => {
    const candidates = [memory({ content: 'Always run pnpm test before committing.' })];
    expect(rankMemoriesForQuery(candidates, 'weekly lunch schedule')).toHaveLength(0);
  });

  it('matches Chinese queries through bigrams', () => {
    const convention = memory({
      kind: 'project_convention',
      content: '提交代码前必须运行测试。',
    });
    const unrelated = memory({ content: 'Use a calm color palette for the UI.' });
    const ranked = rankMemoriesForQuery([unrelated, convention], '提交前测试');
    expect(ranked).toHaveLength(1);
    expect(ranked[0]!.item.content).toContain('提交代码前');
  });

  it('gives an exact phrase a strong bonus', () => {
    const phraseHit = memory({ fingerprint: 'p', content: 'We always run pnpm test on CI.' });
    const wordHit = memory({ fingerprint: 'w', content: 'pnpm and test are separate steps.' });
    const ranked = rankMemoriesForQuery([wordHit, phraseHit], 'run pnpm test');
    expect(ranked[0]!.item.fingerprint).toBe('p');
  });

  it('is deterministic for equal scores via original order', () => {
    const a = memory({ fingerprint: 'a', content: 'shared keyword here' });
    const b = memory({ fingerprint: 'b', content: 'shared keyword there' });
    expect(rankMemoriesForQuery([a, b], 'keyword').map((r) => r.item.fingerprint)).toEqual([
      'a',
      'b',
    ]);
  });
});

describe('selectRecallMemories', () => {
  it('returns nothing for a blank query', () => {
    expect(selectRecallMemories([memory()], '   ')).toEqual([]);
    expect(selectRecallMemories([memory()], undefined)).toEqual([]);
  });

  it('excludes fingerprints already delivered by the baseline layer', () => {
    const a = memory({ fingerprint: 'fp-a', content: 'alpha deployment notes' });
    const b = memory({ fingerprint: 'fp-b', content: 'beta deployment runbook' });
    const selected = selectRecallMemories([a, b], 'deployment', {
      excludeFingerprints: new Set(['fp-a']),
    });
    expect(selected.map((item) => item.fingerprint)).toEqual(['fp-b']);
  });

  it('caps the number of returned memories', () => {
    const candidates = Array.from({ length: 12 }, (_, i) =>
      memory({ fingerprint: `fp-${i}`, content: `deployment note number ${i}` }),
    );
    expect(selectRecallMemories(candidates, 'deployment', { limit: 3 })).toHaveLength(3);
  });
});
