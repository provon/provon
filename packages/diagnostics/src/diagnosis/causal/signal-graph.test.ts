import { describe, expect, it } from 'vitest';
import type { CategoryCausalRole } from '../../taxonomy/finding-types.js';
import { diagnosticSignalFixture } from '../../__fixtures__/diagnostic-signal.js';
import {
  buildCausalGraph,
  DEFAULT_CAUSAL_INFERENCE_OPTIONS,
  reachableFrom,
  rootCauses,
} from './signal-graph.js';

const signal = diagnosticSignalFixture;

describe('causal graph', () => {
  it('builds edges from explicit causality', () => {
    const signals = [
      signal({ id: 'a' }),
      signal({ id: 'b', causality: { kind: 'consequence', causedBy: ['a'] } }),
    ];
    const graph = buildCausalGraph(signals);
    expect(graph.edges.get('a')).toEqual(new Set(['b']));
    expect(graph.edges.get('b')).toEqual(new Set());
  });

  it('selects every source in disconnected chains as a root', () => {
    const signals = [
      signal({ id: 'a' }),
      signal({ id: 'b', causality: { kind: 'consequence', causedBy: ['a'] } }),
      signal({ id: 'c' }),
      signal({ id: 'd', causality: { kind: 'consequence', causedBy: ['c'] } }),
    ];
    expect(
      rootCauses(signals)
        .map((item) => item.id)
        .sort(),
    ).toEqual(['a', 'c']);
  });

  it('returns every reachable signal in a diamond graph', () => {
    const signals = [
      signal({ id: 'a' }),
      signal({ id: 'b', causality: { kind: 'consequence', causedBy: ['a'] } }),
      signal({ id: 'c', causality: { kind: 'consequence', causedBy: ['a'] } }),
      signal({ id: 'd', causality: { kind: 'consequence', causedBy: ['b', 'c'] } }),
    ];
    expect([...reachableFrom(['a'], buildCausalGraph(signals))].sort()).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
  });

  it('ignores self loops and references to missing signals', () => {
    const signals = [
      signal({ id: 'a', causality: { kind: 'consequence', causedBy: ['a'] } }),
      signal({ id: 'b', causality: { kind: 'consequence', causedBy: ['missing'] } }),
    ];
    const graph = buildCausalGraph(signals);
    expect(graph.edges.get('a')).toEqual(new Set());
    expect(graph.edges.get('b')).toEqual(new Set());
    expect(
      rootCauses(signals)
        .map((item) => item.id)
        .sort(),
    ).toEqual(['a', 'b']);
  });

  it('respects reachability depth', () => {
    const signals = [
      signal({ id: 'a' }),
      signal({ id: 'b', causality: { kind: 'consequence', causedBy: ['a'] } }),
      signal({ id: 'c', causality: { kind: 'consequence', causedBy: ['b'] } }),
      signal({ id: 'd', causality: { kind: 'consequence', causedBy: ['c'] } }),
    ];
    const graph = buildCausalGraph(signals);
    expect([...reachableFrom(['a'], graph, 2)].sort()).toEqual(['a', 'b', 'c']);
    expect([...reachableFrom(['a'], graph, 3)].sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('infers root-family to symptom-family edges for common nearby evidence', () => {
    const commonRef = {
      eventId: 'e1',
      traceId: null,
      spanId: null,
      stepIndex: 1,
      source: 'span' as const,
    };
    const signals = [
      signal({
        id: 'runtime',
        categoryKey: 'runtime-interruption',
        evidenceRefs: [commonRef],
        anchor: {
          ...commonRef,
          conversationId: null,
          quotes: [],
          coverage: { sampledStepCount: 0, totalStepCount: 0, omittedStepCount: 0 },
        },
      }),
      signal({
        id: 'claim',
        categoryKey: 'unsupported-claim',
        causality: { kind: 'consequence', causedBy: [] },
        evidenceRefs: [commonRef],
        anchor: {
          ...commonRef,
          eventId: 'e2',
          stepIndex: 5,
          conversationId: null,
          quotes: [],
          coverage: { sampledStepCount: 0, totalStepCount: 0, omittedStepCount: 0 },
        },
      }),
    ];
    const causalRoleFor = (key: string): CategoryCausalRole | undefined =>
      key === 'runtime-interruption' ? 'root' : key === 'unsupported-claim' ? 'symptom' : undefined;

    expect(
      buildCausalGraph(signals, {
        ...DEFAULT_CAUSAL_INFERENCE_OPTIONS,
        autoInfer: false,
      }).edges.get('runtime'),
    ).toEqual(new Set());
    expect(
      buildCausalGraph(signals, { ...DEFAULT_CAUSAL_INFERENCE_OPTIONS, causalRoleFor }).edges.get(
        'runtime',
      ),
    ).toEqual(new Set(['claim']));
  });

  it('does not infer an edge without common evidence or forward sequence', () => {
    const causalRoleFor = (key: string): CategoryCausalRole | undefined =>
      key === 'runtime-interruption' ? 'root' : key === 'unsupported-claim' ? 'symptom' : undefined;
    const runtime = signal({ id: 'runtime', categoryKey: 'runtime-interruption' });
    const claim = signal({
      id: 'claim',
      categoryKey: 'unsupported-claim',
      causality: { kind: 'consequence', causedBy: [] },
    });
    expect(
      buildCausalGraph([runtime, claim], {
        ...DEFAULT_CAUSAL_INFERENCE_OPTIONS,
        causalRoleFor,
      }).edges.get('runtime'),
    ).toEqual(new Set());
  });

  it('returns empty structures for an empty signal set', () => {
    expect(buildCausalGraph([]).edges.size).toBe(0);
    expect(rootCauses([])).toEqual([]);
    expect(reachableFrom([], buildCausalGraph([]))).toEqual(new Set());
  });
});
