/**
 * Review-execution audit counters.
 *
 * Production review (`reviewerDiscoveryPolicy: 'candidates_only'`) is fail-closed:
 * every candidate
 * that reaches the model boundary is counted, and every failure mode (missing
 * reviewer/provider/model, timeout, budget exhaustion, invalid response,
 * exception) leaves the run with zero published findings while still retaining
 * an auditable reason. These counters live on the real
 * {@link ConversationDiagnosisResult} and are projected into finding metadata
 * and run telemetry — never dropped when `findings` is empty.
 */

export type ReviewFailureKind =
  | 'missing_reviewer'
  | 'missing_model'
  | 'timeout'
  | 'budget_exhausted'
  | 'invalid_response'
  | 'exception';

export interface ReviewAuditCounters {
  /** Distinct candidate signals entering discovery (post-dedupe). */
  candidatesDiscovered: number;
  /** Candidates rejected by the deterministic verification stage. */
  candidatesMechanicallyRejected: number;
  /** Candidates handed to the structured model review boundary. */
  candidatesSentToReview: number;
  /** Actual model calls issued (cache misses). */
  reviewCalls: number;
  /** Review results served from the process-local cache. */
  cachedReviewHits: number;
  /** Candidates the reviewer accepted (may publish). */
  accepted: number;
  /** Candidates the reviewer dismissed/rejected. */
  rejected: number;
  /** Candidates abstained on (inconclusive / closure failed / never-decidable). */
  abstained: number;
  /** Total fail-closed review-stage failures (hard, not model abstentions). */
  failures: number;
  /** Per-kind failure tally. */
  failureKinds: Record<ReviewFailureKind, number>;
}

export function emptyReviewAudit(): ReviewAuditCounters {
  return {
    candidatesDiscovered: 0,
    candidatesMechanicallyRejected: 0,
    candidatesSentToReview: 0,
    reviewCalls: 0,
    cachedReviewHits: 0,
    accepted: 0,
    rejected: 0,
    abstained: 0,
    failures: 0,
    failureKinds: {
      missing_reviewer: 0,
      missing_model: 0,
      timeout: 0,
      budget_exhausted: 0,
      invalid_response: 0,
      exception: 0,
    },
  };
}

export function recordReviewFailure(
  audit: ReviewAuditCounters,
  kind: ReviewFailureKind,
  candidates: number,
): void {
  audit.failures += 1;
  audit.failureKinds[kind] += 1;
  // Every hard failure withholds the whole pending batch.
  audit.abstained += candidates;
}

/**
 * Classify a returned {@link ReviewOutput} (or a thrown error) into a fail-closed
 * failure kind. Returns `null` when the output is a genuine model response
 * (even one that abstained) rather than an execution/provider failure.
 */
export function classifyReviewFailure(input: {
  error: unknown;
  reviewMetadata?: Record<string, unknown>;
}): ReviewFailureKind | null {
  if (input.error instanceof ReviewTimeoutError) return 'timeout';
  if (input.error != null) return 'exception';

  const reason =
    typeof input.reviewMetadata?.reason === 'string' ? input.reviewMetadata.reason : null;
  if (reason === 'no_model' || reason === 'model_unavailable') return 'missing_model';
  if (reason === 'budget_exhausted') return 'budget_exhausted';
  if (reason === 'invalid_response' || reason === 'unparseable') return 'invalid_response';
  return null;
}

/** Race the reviewer call against a hard deadline. */
export async function raceReviewWithTimeout<T>(task: Promise<T>, timeoutMs: number): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return task;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ReviewTimeoutError(timeoutMs)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class ReviewTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`review_timed_out_after_${timeoutMs}ms`);
    this.name = 'ReviewTimeoutError';
  }
}
