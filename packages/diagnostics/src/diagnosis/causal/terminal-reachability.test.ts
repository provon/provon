import { describe, expect, it } from 'vitest';
import { diagnosticSignalFixture } from '../../__fixtures__/diagnostic-signal.js';
import type { DiagnosticEvidenceRef } from '../../trajectory/model.js';
import { computeTerminalReachableSignalIds } from './terminal-reachability.js';

function evidence(eventId: string): DiagnosticEvidenceRef {
  return { eventId, traceId: null, spanId: null, stepIndex: null, source: 'span' };
}

const signal = diagnosticSignalFixture;
const FINAL = 'evt-final';

describe('computeTerminalReachableSignalIds', () => {
  it('includes signals that directly anchor the final answer event', () => {
    const signals = [
      signal({ id: 'anchor', evidenceRefs: [evidence(FINAL)] }),
      signal({ id: 'off-anchor', evidenceRefs: [evidence('evt-other')] }),
    ];
    expect([...computeTerminalReachableSignalIds(signals, FINAL)].sort()).toEqual(['anchor']);
  });

  it('includes an explicit causal ancestor of a terminal-anchoring signal', () => {
    // Root r does not quote the answer; it causes symptom s, which does.
    const signals = [
      signal({ id: 'r', evidenceRefs: [evidence('evt-root')] }),
      signal({
        id: 's',
        causality: { kind: 'consequence', causedBy: ['r'] },
        evidenceRefs: [evidence(FINAL)],
      }),
    ];
    expect([...computeTerminalReachableSignalIds(signals, FINAL)].sort()).toEqual(['r', 's']);
  });

  it('walks multi-hop explicit chains back to the distant root', () => {
    const signals = [
      signal({ id: 'r1', evidenceRefs: [evidence('evt-r1')] }),
      signal({
        id: 'r2',
        causality: { kind: 'consequence', causedBy: ['r1'] },
        evidenceRefs: [evidence('evt-r2')],
      }),
      signal({
        id: 's',
        causality: { kind: 'consequence', causedBy: ['r2'] },
        evidenceRefs: [evidence(FINAL)],
      }),
    ];
    expect([...computeTerminalReachableSignalIds(signals, FINAL)].sort()).toEqual([
      'r1',
      'r2',
      's',
    ]);
  });

  it('does NOT promote an independent signal with no explicit chain to the answer', () => {
    // Completed-clean: an independent signal cites a mid-trajectory event and is
    // not an explicit ancestor of anything that anchors the answer.
    const signals = [
      signal({ id: 'clean', evidenceRefs: [evidence('evt-mid')] }),
      signal({ id: 'anchor', evidenceRefs: [evidence(FINAL)] }),
    ];
    expect([...computeTerminalReachableSignalIds(signals, FINAL)].sort()).toEqual(['anchor']);
  });

  it('does NOT promote a consequence whose parent never reaches a terminal anchor', () => {
    const signals = [
      signal({ id: 'r', evidenceRefs: [evidence('evt-r')] }),
      signal({
        id: 's',
        causality: { kind: 'consequence', causedBy: ['r'] },
        evidenceRefs: [evidence('evt-s')],
      }),
    ];
    // Nothing anchors the final answer, so the whole chain stays out.
    expect(computeTerminalReachableSignalIds(signals, FINAL).size).toBe(0);
  });

  it('ignores self loops and causedBy references to missing signals', () => {
    const signals = [
      signal({
        id: 'self',
        evidenceRefs: [evidence(FINAL)],
        causality: { kind: 'consequence', causedBy: ['self'] },
      }),
      signal({
        id: 'orphan',
        evidenceRefs: [evidence('evt-o')],
        causality: { kind: 'consequence', causedBy: ['ghost'] },
      }),
    ];
    expect([...computeTerminalReachableSignalIds(signals, FINAL)].sort()).toEqual(['self']);
  });

  it('returns empty when there is no known final answer event', () => {
    const signals = [signal({ id: 'a', evidenceRefs: [evidence('evt-a')] })];
    expect(computeTerminalReachableSignalIds(signals, null).size).toBe(0);
    expect(computeTerminalReachableSignalIds([], FINAL).size).toBe(0);
  });
});
