import { describe, expect, it, vi } from 'vitest';
import { createSettledAnalysisHandlers, SettledAnalysisBus } from './settled-analysis-bus.js';

describe('createSettledAnalysisHandlers', () => {
  it('registers the three families in canonical order only when bound', () => {
    const enqueue = vi.fn(async () => ({}));
    const guard = { recordTraces: vi.fn(async () => undefined) };
    const memory = { recordTraces: vi.fn(async () => undefined) };

    const handlers = createSettledAnalysisHandlers({
      diagnosticRuleEnqueuer: { enqueueAutomaticRunsForTraces: enqueue },
      guardrailFindingRecorder: guard,
      memoryExtractionRecorder: memory,
    });

    expect(handlers.map((h) => h.name)).toEqual([
      'diagnostic-rules',
      'guardrail-findings',
      'memory-extraction',
    ]);
  });

  it('omits unbound families and returns an empty list', () => {
    expect(createSettledAnalysisHandlers({})).toEqual([]);
  });

  it('maps the diagnostic enqueuer input shape', async () => {
    const enqueue = vi.fn(async () => ({}));
    const [handler] = createSettledAnalysisHandlers({
      diagnosticRuleEnqueuer: { enqueueAutomaticRunsForTraces: enqueue },
    });
    await handler!.run('p1', ['t1']);
    expect(enqueue).toHaveBeenCalledWith('p1', { traceIds: ['t1'] });
  });
});

describe('SettledAnalysisBus', () => {
  it('runs every handler in order with the shared trace ids', async () => {
    const order: string[] = [];
    const bus = new SettledAnalysisBus([
      {
        name: 'a',
        failureMessage: 'failed',
        run: async () => {
          order.push('a');
        },
      },
      {
        name: 'b',
        failureMessage: 'failed',
        run: async () => {
          order.push('b');
        },
      },
    ]);

    await bus.run('p', ['t']);
    expect(order).toEqual(['a', 'b']);
    expect(bus.size).toBe(2);
    expect(bus.isEmpty).toBe(false);
  });

  it('isolates a failing handler so later handlers still run', async () => {
    const sink = vi.fn();
    const later = vi.fn(async () => undefined);
    const bus = new SettledAnalysisBus(
      [
        {
          name: 'memory-extraction',
          failureMessage: 'recording failed',
          run: async () => {
            throw new Error('boom');
          },
        },
        { name: 'later', failureMessage: 'failed', run: later },
      ],
      sink,
    );

    await expect(bus.run('p', ['t'])).resolves.toBeUndefined();
    expect(later).toHaveBeenCalledOnce();
    expect(sink).toHaveBeenCalledWith('[memory-extraction] recording failed', expect.any(Error));
  });

  it('is empty when no handlers are registered', async () => {
    const bus = new SettledAnalysisBus([]);
    expect(bus.isEmpty).toBe(true);
    await expect(bus.run('p', [])).resolves.toBeUndefined();
  });

  it('propagates a non-isolated handler failure and skips later handlers', async () => {
    const sink = vi.fn();
    const later = vi.fn(async () => undefined);
    const bus = new SettledAnalysisBus(
      [
        {
          name: 'diagnostic-rules',
          failureMessage: 'run enqueue failed',
          isolate: false,
          run: async () => {
            throw new Error('analysis queue unavailable');
          },
        },
        { name: 'guardrail-findings', failureMessage: 'recording failed', run: later },
      ],
      sink,
    );

    await expect(bus.run('p', ['t'])).rejects.toThrow('analysis queue unavailable');
    expect(later).not.toHaveBeenCalled();
    expect(sink).not.toHaveBeenCalled();
  });

  it('marks the diagnostic handler non-isolated when configured to propagate', () => {
    const [diagnostic] = createSettledAnalysisHandlers(
      { diagnosticRuleEnqueuer: { enqueueAutomaticRunsForTraces: vi.fn() } },
      { diagnosticFailure: 'propagate' },
    );
    expect(diagnostic?.isolate).toBe(false);
  });
});
