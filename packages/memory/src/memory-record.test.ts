import { describe, expect, it } from 'vitest';
import {
  createMemoryRecord,
  normalizeMemoryContent,
  normalizeMemoryTopics,
  validateMemoryContent,
  MEMORY_TOPIC_MAX_COUNT,
} from './memory-record.js';

describe('memory content validation', () => {
  it('normalizes whitespace and unicode forms', () => {
    expect(normalizeMemoryContent('  Run   pnpm\ntest  ')).toBe('Run pnpm test');
  });

  it('enforces the length bounds', () => {
    expect(validateMemoryContent('short')).toBe('content must be at least 8 characters');
    expect(validateMemoryContent('x'.repeat(1_001))).toBe(
      'content must be at most 1000 characters',
    );
    expect(validateMemoryContent('Always run pnpm test before committing.')).toBeNull();
  });

  it('rejects credential-looking content', () => {
    expect(
      validateMemoryContent('Deploy with token ghp_abcdefghijklmnopqrstuvwxyz0123456789'),
    ).toBe('content must not contain secrets or credentials');
  });
});

describe('memory topics and records', () => {
  it('normalizes topics with a cap', () => {
    const topics = normalizeMemoryTopics([
      '  pnpm ',
      'pnpm',
      '',
      ...Array.from({ length: MEMORY_TOPIC_MAX_COUNT }, (_, index) => `topic-${index}`),
    ]);
    expect(topics[0]).toBe('pnpm');
    expect(topics).toHaveLength(MEMORY_TOPIC_MAX_COUNT);
  });

  it('creates an active record with content, topics and fingerprint', () => {
    const record = createMemoryRecord({
      projectId: 'proj_1',
      content: 'Deploy through the release branch.',
      topics: ['release'],
      fingerprint: 'fp',
      citations: [],
      now: 10,
    });
    expect(record).toMatchObject({
      projectId: 'proj_1',
      status: 'active',
      content: 'Deploy through the release branch.',
      topics: ['release'],
      fingerprint: 'fp',
      createdAt: 10,
      updatedAt: 10,
    });
  });
});
