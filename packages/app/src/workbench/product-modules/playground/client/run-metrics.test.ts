import { describe, expect, it } from 'vitest';
import {
  durationDelta,
  formatDuration,
  outputRate,
  RunMetricsCollector,
  type RunMetrics,
} from './run-metrics';

/** Deterministic clock so timings are asserted exactly, not approximately. */
function clock(times: number[]): () => number {
  let index = 0;
  return () => times[Math.min(index++, times.length - 1)];
}

describe('RunMetricsCollector', () => {
  it('captures first-token latency from the first chunk only', () => {
    const collector = new RunMetricsCollector(clock([1000, 1200, 1500, 1800]));
    collector.recordToken('Hello');
    collector.recordToken(' world');
    collector.finish();

    const metrics = collector.snapshot();
    expect(metrics.ttftMs).toBe(200);
    expect(metrics.durationMs).toBe(500);
  });

  it('counts streamed characters across chunks', () => {
    const collector = new RunMetricsCollector(clock([0, 1, 2, 3]));
    collector.recordToken('abc');
    collector.recordToken('de');
    expect(collector.snapshot().outputChars).toBe(5);
  });

  it('reports no first-token latency when nothing streamed', () => {
    const collector = new RunMetricsCollector(clock([0, 400]));
    collector.finish();
    const metrics = collector.snapshot();
    expect(metrics.ttftMs).toBeNull();
    expect(metrics.durationMs).toBe(400);
  });

  it('reports elapsed time before the run finishes, so a live column can tick', () => {
    const collector = new RunMetricsCollector(clock([0, 100, 250]));
    collector.recordToken('x');
    expect(collector.snapshot().durationMs).toBe(250);
  });

  it('keeps the first completion time when finish is called twice', () => {
    const collector = new RunMetricsCollector(clock([0, 500, 9000]));
    collector.finish();
    collector.finish();
    expect(collector.snapshot().durationMs).toBe(500);
  });
});

describe('formatDuration', () => {
  it('uses milliseconds below a second', () => {
    expect(formatDuration(0)).toBe('0ms');
    expect(formatDuration(842)).toBe('842ms');
  });

  it('uses seconds with one decimal below a minute', () => {
    expect(formatDuration(1000)).toBe('1.0s');
    expect(formatDuration(12_340)).toBe('12.3s');
  });

  it('uses minutes and seconds beyond a minute', () => {
    expect(formatDuration(65_000)).toBe('1m 5s');
  });
});

function metrics(overrides: Partial<RunMetrics>): RunMetrics {
  return { ttftMs: null, durationMs: null, outputChars: 0, ...overrides };
}

describe('outputRate', () => {
  it('computes characters per second', () => {
    expect(outputRate(metrics({ durationMs: 2000, outputChars: 400 }))).toBe(200);
  });

  it('refuses to extrapolate from a sample that is too short', () => {
    expect(outputRate(metrics({ durationMs: 100, outputChars: 50 }))).toBeNull();
  });

  it('returns null when nothing was produced', () => {
    expect(outputRate(metrics({ durationMs: 5000, outputChars: 0 }))).toBeNull();
  });
});

describe('durationDelta', () => {
  it('reports how much slower a run was than the fastest', () => {
    expect(durationDelta(metrics({ durationMs: 3000 }), 1200)).toBe(1800);
  });

  it('returns null for the fastest run itself', () => {
    expect(durationDelta(metrics({ durationMs: 1200 }), 1200)).toBeNull();
  });

  it('returns null when there is no baseline to compare against', () => {
    expect(durationDelta(metrics({ durationMs: 1200 }), null)).toBeNull();
  });
});
