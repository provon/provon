/**
 * Internal reviewer discovery policy — owned only inside the review layer.
 *
 * This is NOT a product mode: it decides, for a reviewed-diagnosis run, whether
 * the structured reviewer only adjudicates candidates the rules already emitted,
 * or also scans the whole normalized trajectory to surface problems no rule
 * caught. The diagnosis profile itself is {@link DiagnosisProfile}; rule-signals
 * runs never enter the reviewer at all.
 *
 * - `candidates_only`: adjudicate only rule-emitted candidates; a clean
 *   conversation makes no model call.
 * - `whole_trajectory`: additionally ask the reviewer to discover over the full
 *   trajectory (always makes one call).
 */
export const REVIEWER_DISCOVERY_POLICIES = ['candidates_only', 'whole_trajectory'] as const;
export type ReviewerDiscoveryPolicy = (typeof REVIEWER_DISCOVERY_POLICIES)[number];
