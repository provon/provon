/**
 * The check profile a run produces. Two distinct profiles share the same
 * deterministic core; the difference is what the run is allowed to compute and
 * emit.
 *
 * - `rule-signals` — deterministic rule sweep only. Emits mechanically confirmed
 *   signals plus credible-but-unclosed leads queued for a later review. It runs
 *   NO structured semantic review, builds no causal graph, labels no root/symptom
 *   observation roles, selects no root cause, and runs no diversity tiering: its
 *   findings are flat. It retains only the pure orphan-consequence publication
 *   suppression (a consequence whose declared causal parent never published).
 *   Output kind is `signals`.
 * - `reviewed-check` — the full reviewed pipeline: rule candidates plus the
 *   structured model review that accepts / rejects / merges candidates, causal
 *   adjudication, and root-cause selection. Output kind is `check`.
 *
 * This module owns only the profile identity and the core pipeline's review gate
 * (`reviewerRunsForProfile`). The richer per-profile capability record
 * (outputKind / causalAdjudication / rootCauseSelection / emitsStatuses) is an
 * eval/run-metadata projection — it lives in the eval runner
 * (`scripts/evaluations/check-capabilities.ts`), not in the production
 * package core.
 */
export const CHECK_PROFILES = ['rule-signals', 'reviewed-check'] as const;
export type CheckProfile = (typeof CHECK_PROFILES)[number];

/** What this profile emits: standalone signals, or a root-cause-selected check. */
export type CheckOutputKind = 'signals' | 'check';

/** Whether a profile string is one of the known {@link CheckProfile}s. */
export function isCheckProfile(value: string): value is CheckProfile {
  return (CHECK_PROFILES as readonly string[]).includes(value);
}

/** The profile the CLI / runner / Workbench default to. */
export const DEFAULT_CHECK_PROFILE: CheckProfile = 'reviewed-check';

/**
 * Whether the structured reviewer runs at all for this check profile. This is
 * the ONLY profile capability the production core consults: the deterministic
 * pipeline gates semantic review on `reviewed-check`. Everything else about a
 * profile (outputKind, causalAdjudication, rootCauseSelection, emitsStatuses) is
 * an eval/run-metadata projection owned by the eval runner, not the core.
 */
export function reviewerRunsForProfile(profile: CheckProfile): boolean {
  return profile === 'reviewed-check';
}
