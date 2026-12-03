import { describe, expect, it } from 'vitest';
import { bucketFindingDetectionCounts, buildSparklinePath } from './finding-detection-sparkline';

describe('bucketFindingDetectionCounts', () => {
  it('buckets exact detection timestamps within the selected time window', () => {
    expect(
      bucketFindingDetectionCounts(
        [occurrence('c-1', [10, 20]), occurrence('c-2', [55]), occurrence('c-3', [120])],
        0,
        100,
        4,
      ),
    ).toEqual([2, 0, 1, 0]);
  });
});

describe('buildSparklinePath', () => {
  it('renders a deterministic smooth path', () => {
    expect(buildSparklinePath([0, 2, 1], 12, 10)).toBe(
      'M 1.00 8.00 C 1.63 7.25 4.75 2.38 6.00 2.00 C 7.25 2.00 10.38 4.63 11.00 5.00',
    );
  });

  it('keeps smooth control points inside the drawing bounds', () => {
    const path = buildSparklinePath([0, 5, 0, 5, 0], 72, 24);
    const coordinates = [
      ...path.matchAll(/(?:M|C) ([\d.]+) ([\d.]+)(?: ([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+))?/g),
    ]
      .flatMap((match) => [match[2], match[4], match[6]])
      .filter((value): value is string => value !== undefined)
      .map(Number);

    expect(path).toContain(' C ');
    expect(coordinates.every((value) => value >= 2 && value <= 22)).toBe(true);
  });
});

function occurrence(conversationId: string, detectionTimestamps: number[]) {
  return { conversationId, latestTraceId: null, detectionTimestamps };
}
