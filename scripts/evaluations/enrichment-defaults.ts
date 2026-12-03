/**
 * Trajectory-enrichment defaults used by the formal ATD evaluation runner
 * (`diagnosis.ts`, wired through `args.ts`) and the offline calibration dump
 * (`calibration-dump.ts`). Both consumers enrich collected trajectories with
 * the same source-agnostic, keyword/OTel adapter. Before this module the two
 * scripts hard-coded divergent `inferProseDelegation` defaults (formal eval
 * off, calibration on), so the calibration threshold sweep scored signals on
 * synthesized prose-delegation spans that the formal baseline never produced.
 *
 * This module owns the single source of truth for the enrichment toggle pack. It
 * is a pure data/helper module: it reads no `process.argv` and no environment
 * variables, so the calibration dump can import it without triggering the CLI
 * `args` singleton (which parses argv and throws on malformed input). CLI/env
 * overrides still flow in from `args.ts` at the formal-eval boundary.
 */
import type {
  TrajectoryCueMatcher,
  TrajectoryEnrichmentOptions,
} from '@provon/observability/conversation/trajectory-enrichment';

/**
 * The default enrichment toggle pack. `inferProseDelegation` defaults to OFF:
 * it is an explicit opt-in adapter, not part of the baseline projection.
 */
export const EVAL_TRAJECTORY_ENRICHMENT_DEFAULTS = {
  enabled: true,
  inferError: true,
  inferHandoff: true,
  inferProseDelegation: false,
} as const;

/** Per-run overrides the caller (CLI/env or calibration) supplies on top of defaults. */
export interface EvaluationEnrichmentOverrides {
  /** Master switch; absent => {@link EVAL_TRAJECTORY_ENRICHMENT_DEFAULTS.enabled}. */
  enabled?: boolean;
  /**
   * Prose-delegation synthesis request. Absent => default OFF. It is AND-ed with
   * `enabled` because enrichment must be on for any adapter to run.
   */
  inferProseDelegation?: boolean;
}

/**
 * Resolve a complete {@link TrajectoryEnrichmentOptions} from defaults + overrides
 * + the injected cue matcher. The two mechanical inference adapters
 * (`inferError`, `inferHandoff`) are always on at the evaluation default; only the
 * master switch and the opt-in prose-delegation adapter vary.
 */
export function resolveEvaluationEnrichmentOptions(
  overrides: EvaluationEnrichmentOverrides,
  cueMatcher: TrajectoryCueMatcher,
): TrajectoryEnrichmentOptions {
  const enabled = overrides.enabled ?? EVAL_TRAJECTORY_ENRICHMENT_DEFAULTS.enabled;
  return {
    enabled,
    inferError: EVAL_TRAJECTORY_ENRICHMENT_DEFAULTS.inferError,
    inferHandoff: EVAL_TRAJECTORY_ENRICHMENT_DEFAULTS.inferHandoff,
    inferProseDelegation:
      enabled &&
      (overrides.inferProseDelegation ?? EVAL_TRAJECTORY_ENRICHMENT_DEFAULTS.inferProseDelegation),
    cueMatcher,
  };
}
