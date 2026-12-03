import type { FindingStage, FindingType } from '../taxonomy/finding-types.js';
import type { EmitCueInput } from './cue.js';
import type { Observation } from './observation.js';
import type { DetectorInput } from './types.js';

/** Input handed to a detector, plus the sink for neutral review cues. */
export interface DetectorContext extends DetectorInput {
  /** Attach a neutral, event-anchored evidence cue for the review bundle. */
  cue(input: EmitCueInput): void;
}

/**
 * A deterministic diagnostic detector.
 *
 * `evaluate` returns zero or more closed observations and may attach neutral cues
 * through `ctx.cue`. A purely lexical detector returns no observations and only cues.
 */
export interface DiagnosticDetector {
  /** Stable kebab-case detector key. */
  readonly key: string;
  /** The single finding type established by a closed observation. */
  readonly findingType: FindingType;
  /** Finding type used to route this detector's neutral cues into model review. */
  readonly reviewLens?: FindingType;
  /** Override the finding type's default stage for closed observations. */
  readonly stage?: FindingStage;
  evaluate(ctx: DetectorContext): Observation[];
}
