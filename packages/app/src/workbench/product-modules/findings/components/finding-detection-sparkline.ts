import type { FindingConversationOccurrence } from '@provon/diagnostics/findings/occurrences';

export function bucketFindingDetectionCounts(
  occurrences: readonly FindingConversationOccurrence[],
  startMs: number,
  endMs: number,
  bucketCount = 12,
): number[] {
  const normalizedBucketCount = Math.max(1, Math.floor(bucketCount));
  const values = Array<number>(normalizedBucketCount).fill(0);
  const duration = Math.max(1, endMs - startMs);
  for (const occurrence of occurrences) {
    for (const detectedAt of occurrence.detectionTimestamps) {
      if (detectedAt < startMs || detectedAt >= endMs) continue;
      const index = Math.min(
        normalizedBucketCount - 1,
        Math.floor(((detectedAt - startMs) / duration) * normalizedBucketCount),
      );
      values[index] += 1;
    }
  }
  return values;
}

export function buildSparklinePath(
  values: readonly number[],
  width: number,
  height: number,
): string {
  if (values.length === 0) return '';
  const max = Math.max(1, ...values);
  const horizontalPadding = 1;
  const verticalPadding = 2;
  const usableWidth = Math.max(0, width - horizontalPadding * 2);
  const usableHeight = Math.max(0, height - verticalPadding * 2);
  const points = values.map((value, index) => ({
    x:
      values.length === 1
        ? width / 2
        : horizontalPadding + (index / (values.length - 1)) * usableWidth,
    y: height - verticalPadding - (value / max) * usableHeight,
  }));

  if (points.length === 1) {
    return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  }

  const tension = 0.75;
  const clampY = (value: number) =>
    Math.min(height - verticalPadding, Math.max(verticalPadding, value));
  const commands = [`M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`];

  for (let index = 0; index < points.length - 1; index += 1) {
    const previous = points[Math.max(0, index - 1)];
    const current = points[index];
    const next = points[index + 1];
    const following = points[Math.min(points.length - 1, index + 2)];
    const controlScale = tension / 6;
    const control1X = current.x + (next.x - previous.x) * controlScale;
    const control1Y = clampY(current.y + (next.y - previous.y) * controlScale);
    const control2X = next.x - (following.x - current.x) * controlScale;
    const control2Y = clampY(next.y - (following.y - current.y) * controlScale);

    commands.push(
      `C ${control1X.toFixed(2)} ${control1Y.toFixed(2)} ${control2X.toFixed(2)} ${control2Y.toFixed(2)} ${next.x.toFixed(2)} ${next.y.toFixed(2)}`,
    );
  }

  return commands.join(' ');
}
