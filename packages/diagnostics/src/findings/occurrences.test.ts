import { describe, expect, it } from 'vitest';
import {
  getFindingOccurrenceDetectionCount,
  getFindingOccurrenceLastDetectedAt,
  getLatestFindingConversationOccurrence,
  upsertFindingConversationOccurrence,
} from './occurrences.js';

const MAX_CONVERSATIONS = 50;
const MAX_DETECTIONS_PER_CONVERSATION = 50;

describe('upsertFindingConversationOccurrence', () => {
  it('appends a new conversation occurrence', () => {
    expect(
      upsertFindingConversationOccurrence([], {
        conversationId: 'c1',
        traceId: 't1',
        detectedAt: 100,
      }),
    ).toEqual([
      {
        conversationId: 'c1',
        latestTraceId: 't1',
        detectionTimestamps: [100],
        trimmedDetectionCount: 0,
      },
    ]);
  });

  it('ignores detections without a conversation id', () => {
    const existing = [occurrence('c1', 't1', [100])];
    const result = upsertFindingConversationOccurrence(existing, {
      conversationId: null,
      traceId: 't2',
      detectedAt: 200,
    });

    expect(result).toEqual(existing);
  });

  it('is idempotent for the same detection timestamp', () => {
    const existing = [occurrence('c1', 't1', [100])];
    expect(
      upsertFindingConversationOccurrence(existing, {
        conversationId: 'c1',
        traceId: 't1',
        detectedAt: 100,
      }),
    ).toEqual(existing);
  });

  it('accumulates and orders exact detection timestamps', () => {
    const result = upsertFindingConversationOccurrence([occurrence('c1', 't1', [100])], {
      conversationId: 'c1',
      traceId: 't2',
      detectedAt: 300,
    });

    expect(result).toEqual([
      {
        conversationId: 'c1',
        latestTraceId: 't2',
        detectionTimestamps: [100, 300],
        trimmedDetectionCount: 0,
      },
    ]);
  });

  it('keeps the latest trace when detections arrive out of order', () => {
    const result = upsertFindingConversationOccurrence([occurrence('c1', 't2', [300])], {
      conversationId: 'c1',
      traceId: 't1',
      detectedAt: 200,
    });

    expect(result[0]).toEqual({
      conversationId: 'c1',
      latestTraceId: 't2',
      detectionTimestamps: [200, 300],
      trimmedDetectionCount: 0,
    });
  });

  it('keeps distinct conversations ordered by most recent detection', () => {
    const result = upsertFindingConversationOccurrence([occurrence('older', 't-old', [100])], {
      conversationId: 'newer',
      traceId: 't-new',
      detectedAt: 500,
    });

    expect(result.map((item) => item.conversationId)).toEqual(['newer', 'older']);
  });

  it('does not mutate the existing occurrence list', () => {
    const existing = [occurrence('c1', 't1', [100])];
    upsertFindingConversationOccurrence(existing, {
      conversationId: 'c1',
      traceId: 't2',
      detectedAt: 200,
    });

    expect(existing).toEqual([occurrence('c1', 't1', [100])]);
  });
});

describe('occurrence retention', () => {
  it('caps detections per conversation and counts what it dropped', () => {
    const detections = Array.from(
      { length: MAX_DETECTIONS_PER_CONVERSATION },
      (_, index) => index + 1,
    );
    const result = upsertFindingConversationOccurrence([occurrence('c1', 't1', detections)], {
      conversationId: 'c1',
      traceId: 't2',
      detectedAt: 10_000,
    });

    const merged = result[0]!;
    expect(merged.detectionTimestamps).toHaveLength(MAX_DETECTIONS_PER_CONVERSATION);
    // The oldest detection is dropped, the newest is kept.
    expect(merged.detectionTimestamps[0]).toBe(2);
    expect(merged.detectionTimestamps.at(-1)).toBe(10_000);
    expect(merged.trimmedDetectionCount).toBe(1);
  });

  it('keeps reporting a truthful total count after trimming', () => {
    const detections = Array.from(
      { length: MAX_DETECTIONS_PER_CONVERSATION },
      (_, index) => index + 1,
    );
    const result = upsertFindingConversationOccurrence([occurrence('c1', 't1', detections)], {
      conversationId: 'c1',
      traceId: 't2',
      detectedAt: 10_000,
    });

    const merged = result[0]!;
    expect(merged.detectionTimestamps.length + merged.trimmedDetectionCount).toBe(
      MAX_DETECTIONS_PER_CONVERSATION + 1,
    );
  });

  it('caps tracked conversations, dropping the least recent', () => {
    const existing = Array.from({ length: MAX_CONVERSATIONS }, (_, index) =>
      occurrence(`c${index}`, `t${index}`, [index + 1]),
    );
    const result = upsertFindingConversationOccurrence(existing, {
      conversationId: 'newest',
      traceId: 't-new',
      detectedAt: 999_999,
    });

    expect(result).toHaveLength(MAX_CONVERSATIONS);
    expect(result[0]?.conversationId).toBe('newest');
    // c0 held the oldest detection, so it is the one evicted.
    expect(result.some((item) => item.conversationId === 'c0')).toBe(false);
  });
});

describe('occurrence projections', () => {
  it('derives count and last detection from the recorded timestamps', () => {
    const value = occurrence('c1', 't1', [100, 300], 4);

    expect(getFindingOccurrenceDetectionCount(value)).toBe(6);
    expect(getFindingOccurrenceLastDetectedAt(value)).toBe(300);
  });

  it('selects the latest occurrence without mutating the input order', () => {
    const values = [occurrence('older', 't1', [100]), occurrence('newer', 't2', [500])];

    expect(getLatestFindingConversationOccurrence(values)?.conversationId).toBe('newer');
    expect(values.map((value) => value.conversationId)).toEqual(['older', 'newer']);
    expect(getLatestFindingConversationOccurrence([])).toBeNull();
  });
});

function occurrence(
  conversationId: string,
  latestTraceId: string,
  detectionTimestamps: number[],
  trimmedDetectionCount = 0,
) {
  return { conversationId, latestTraceId, detectionTimestamps, trimmedDetectionCount };
}
