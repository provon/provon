/** Gateway route for Auto Router; reviews with no pinned model use it. */
export const AUTO_ROUTER_MODEL = 'auto';

/**
 * Effective review route: a concrete pin is trimmed, while an unpinned,
 * blank, or literal `auto` review model routes through Auto Router.
 */
export function reviewModelRoute(reviewModel: string | null | undefined): string {
  const trimmed = reviewModel?.trim();
  return trimmed && trimmed.toLowerCase() !== AUTO_ROUTER_MODEL ? trimmed : AUTO_ROUTER_MODEL;
}

/**
 * Rule configuration pin: `null` when the rule pins no model, so the merged
 * review routes through Auto Router.
 */
export function pinnedReviewModel(reviewModel: string | null | undefined): string | null {
  const route = reviewModelRoute(reviewModel);
  return route === AUTO_ROUTER_MODEL ? null : route;
}
