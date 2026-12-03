import type { DiagnosticSignal } from '../../signals/types.js';

/**
 * Post-detection causal linking phase.
 *
 * Detectors may declare `metadata.causesLifecycleKeys` on a root signal to
 * assert that it causes plan-step signals carrying a matching
 * `metadata.planStepLifecycleKey`. This function resolves those declarations
 * into explicit causality edges AFTER all detectors have run, so the result is
 * independent of detector execution order.
 *
 * It enriches the supplied `signals` array in place: it is a pipeline-internal
 * stage, not a detector, and it never reads or writes anything outside the
 * signals handed to it.
 */
export function applyLifecycleCausalLinks(signals: DiagnosticSignal[]): void {
  if (signals.length === 0) return;

  // Index every root signal by the lifecycle keys it claims to explain.
  const rootsByLifecycleKey = new Map<string, DiagnosticSignal[]>();
  for (const signal of signals) {
    const declared = signal.metadata?.causesLifecycleKeys;
    if (!Array.isArray(declared)) continue;
    for (const key of declared) {
      if (typeof key !== 'string') continue;
      const list = rootsByLifecycleKey.get(key) ?? [];
      list.push(signal);
      rootsByLifecycleKey.set(key, list);
    }
  }
  if (rootsByLifecycleKey.size === 0) return;

  for (const symptom of signals) {
    if (symptom.categoryKey !== 'plan-step-omitted') continue;
    const lifecycleKey = symptom.metadata?.planStepLifecycleKey;
    if (typeof lifecycleKey !== 'string') continue;

    const roots = rootsByLifecycleKey.get(lifecycleKey);
    if (!roots || roots.length === 0) continue;

    symptom.causality.kind = 'consequence';
    for (const root of roots) {
      if (root.id === symptom.id) continue;

      if (!symptom.causality.causedBy.includes(root.id)) {
        symptom.causality.causedBy.push(root.id);
      }
    }
  }
}
