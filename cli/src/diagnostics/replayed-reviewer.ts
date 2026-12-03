import { emptyReviewResult, parseReviewResponse } from '@provon/diagnostics/review/review-response';
import type { ReviewInput } from '@provon/diagnostics/review/review-request';
import type { SignalReviewer } from '@provon/diagnostics/review/schema';

/**
 * Reviewer that resolves responses from a pre-recorded envelope.
 *
 * Useful for non-interactive CLI workflows where an external agent has already
 * produced the raw review text. Responses are keyed by
 * `conversationId`.
 */
export function createReplayedSignalReviewer(responses: Record<string, unknown>[]): SignalReviewer {
  const byConversation = new Map(
    responses.map((response) => [
      typeof response.conversationId === 'string' ? response.conversationId : '',
      response,
    ]),
  );

  return {
    async evaluate(input: ReviewInput) {
      const response = byConversation.get(input.bundle.conversationId);
      if (!response) {
        return emptyReviewResult(input.bundle, {
          error: `No review response matched ${input.bundle.conversationId}.`,
          reason: 'missing_review_response',
        });
      }
      const raw =
        typeof response.output_text === 'string' ? response.output_text : JSON.stringify(response);
      const { verdicts, discoveries } = parseReviewResponse(raw, input.bundle);
      return {
        verdicts,
        discoveries,
        reviewerRefs: ['agent:current'],
        error: null,
        metadata: {},
      };
    },
  };
}
