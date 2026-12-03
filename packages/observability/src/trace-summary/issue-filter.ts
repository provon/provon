import type { TraceSummary } from './read-model.js';

export type TraceIssueFilter = 'errors' | 'guardrails';

/** Guardrails are evidenced only by actual match events. */
export function traceHasGuardrailSignal(trace: TraceSummary): boolean {
  return Object.values(trace.guardrail_hits).some((count) => count > 0);
}

export function traceMatchesIssue(trace: TraceSummary, issue?: TraceIssueFilter): boolean {
  if (issue === 'errors')
    return trace.status.toLowerCase() === 'error' || trace.error_span_count > 0;
  if (issue === 'guardrails') return traceHasGuardrailSignal(trace);
  return true;
}
