/**
 * The diagnosis profile a run produces. Two distinct profiles share the same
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
 * - `reviewed-diagnosis` — the full reviewed pipeline: rule candidates plus the
 *   structured model review that accepts / rejects / merges candidates, causal
 *   adjudication, and root-cause selection. Output kind is `diagnosis`.
 *
 * This module owns only the profile identity and the core pipeline's review gate
 * (`reviewerRunsForProfile`). The richer per-profile capability record
 * (outputKind / causalAdjudication / rootCauseSelection / emitsStatuses) is an
 * eval/run-metadata projection — it lives in the eval runner
 * (`scripts/evaluations/diagnosis-capabilities.ts`), not in the production
 * package core.
 */
export const DIAGNOSIS_PROFILES = ['rule-signals', 'reviewed-diagnosis'] as const;
export type DiagnosisProfile = (typeof DIAGNOSIS_PROFILES)[number];

/** What this profile emits: standalone signals, or a root-cause-selected diagnosis. */
export type DiagnosisOutputKind = 'signals' | 'diagnosis';

/** Whether a profile string is one of the known {@link DiagnosisProfile}s. */
export function isDiagnosisProfile(value: string): value is DiagnosisProfile {
  return (DIAGNOSIS_PROFILES as readonly string[]).includes(value);
}

/** The profile the CLI / runner / Workbench default to. */
export const DEFAULT_DIAGNOSIS_PROFILE: DiagnosisProfile = 'reviewed-diagnosis';

/**
 * Whether the structured reviewer runs at all for this diagnosis profile. This is
 * the ONLY profile capability the production core consults: the deterministic
 * pipeline gates semantic review on `reviewed-diagnosis`. Everything else about a
 * profile (outputKind, causalAdjudication, rootCauseSelection, emitsStatuses) is
 * an eval/run-metadata projection owned by the eval runner, not the core.
 */
export function reviewerRunsForProfile(profile: DiagnosisProfile): boolean {
  return profile === 'reviewed-diagnosis';
}
