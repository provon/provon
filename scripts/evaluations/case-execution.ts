/**
 * Per-case execution isolation for the ATD runner.
 *
 * One case throwing must never discard the submissions every other case in the
 * same round already produced. This module owns the outcome accounting that
 * makes that true: every selected case is classified as exactly one of
 *   - succeeded: the case produced a submission;
 *   - failed:    the case threw while loading/projecting/diagnosing; the error
 *                is recorded verbatim and the loop continues;
 *   - skipped:   the case was selected but deliberately not attempted (a generic
 *                precondition, never a case-id/source special-case).
 *
 * It is pure and IO-free: the runner supplies the per-case processor; tests
 * inject a processor that throws or skips for one case and assert the others
 * survive. No case id, source name, or dataset name appears here.
 */

export type CaseOutcomeStatus = 'succeeded' | 'failed' | 'skipped';

/** Result of processing one case: either a produced value, a failure, or a skip. */
export type CaseOutcome<T> =
  | { caseId: string; status: 'succeeded'; result: T; error: null }
  | { caseId: string; status: 'failed'; result: null; error: string }
  | { caseId: string; status: 'skipped'; result: null; error: string };

/**
 * What a per-case processor returns. A plain value is a success; a
 * `{ skip: reason }` result marks the case skipped without throwing; throwing
 * marks it failed.
 */
export type CaseProcessorResult<T> = T | { skip: string };

export interface CaseRunStats {
  /** Cases the loop attempted (succeeded + failed). */
  attempted: number;
  /** Cases that produced a submission. */
  succeeded: number;
  /** Cases that threw during processing; the error is retained. */
  failed: number;
  /** Cases selected but deliberately not attempted, with a reason. */
  skipped: number;
}

export interface CaseRun<T> {
  outcomes: CaseOutcome<T>[];
  stats: CaseRunStats;
}

function isSkipResult<T>(value: CaseProcessorResult<T>): value is { skip: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { skip?: unknown }).skip === 'string'
  );
}

/**
 * Run one processor over each case id, isolating every case in try/catch.
 * Thrown errors never escape: they are captured as a `failed` outcome and the
 * loop moves on. The returned `outcomes` array has exactly one entry per
 * selected case id, in selection order, so a caller can line them up with meta.
 */
export function runCasesIsolated<T>(
  caseIds: readonly string[],
  processor: (caseId: string) => CaseProcessorResult<T> | Promise<CaseProcessorResult<T>>,
): Promise<CaseRun<T>> {
  return (async () => {
    const outcomes: CaseOutcome<T>[] = [];
    for (const caseId of caseIds) {
      let outcome: CaseOutcome<T>;
      try {
        const value = await processor(caseId);
        if (isSkipResult<T>(value)) {
          outcome = { caseId, status: 'skipped', result: null, error: value.skip };
        } else {
          outcome = { caseId, status: 'succeeded', result: value, error: null };
        }
      } catch (error) {
        outcome = {
          caseId,
          status: 'failed',
          result: null,
          error: error instanceof Error ? error.message : String(error),
        };
      }
      outcomes.push(outcome);
    }
    const stats: CaseRunStats = {
      attempted: outcomes.filter((o) => o.status !== 'skipped').length,
      succeeded: outcomes.filter((o) => o.status === 'succeeded').length,
      failed: outcomes.filter((o) => o.status === 'failed').length,
      skipped: outcomes.filter((o) => o.status === 'skipped').length,
    };
    return { outcomes, stats };
  })();
}
