import { describe, expect, it } from 'vitest';
import { buildRelevancePrompt, parseRelevanceDecision } from './relevance.js';

describe('relevance screening', () => {
  it('builds a numbered focus prompt', () => {
    const prompt = buildRelevancePrompt(['build commands', 'deploy steps']);
    const user = prompt.user('evidence');
    expect(prompt.system).toContain('relevance filter');
    expect(user).toContain('1. build commands');
    expect(user).toContain('2. deploy steps');
    expect(user).toContain('evidence');
  });

  it('parses a strict JSON decision', () => {
    expect(parseRelevanceDecision('{"relevant":true}')).toEqual({ relevant: true });
    expect(parseRelevanceDecision('{"relevant":false}')).toEqual({ relevant: false });
  });

  it('tolerates fenced JSON, whitespace and string booleans', () => {
    expect(parseRelevanceDecision('```json\n{"relevant":false}\n```')).toEqual({
      relevant: false,
    });
    expect(parseRelevanceDecision('{"relevant":"true"}')).toEqual({ relevant: true });
    expect(parseRelevanceDecision('{"relevant":"false"}')).toEqual({ relevant: false });
  });

  it('returns null for unparseable or ambiguous output so callers fail open', () => {
    expect(parseRelevanceDecision('sorry, I cannot')).toBeNull();
    expect(parseRelevanceDecision(null)).toBeNull();
    expect(parseRelevanceDecision('{"matchedIndexes":[1]}')).toBeNull();
  });
});
