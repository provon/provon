/**
 * Persisted ranking keys for the Finding queue.
 *
 * The Findings list orders by regression, then severity, then how many
 * conversations a cluster was seen in. Deriving those from `CASE` expressions
 * and `json_array_length` at query time makes the ordering unindexable, so the
 * store persists them as columns and this module owns how they are computed.
 */
import { builtinDiagnostic } from '../detectors/catalog.js';
import type { FindingStage } from '../taxonomy/finding-types.js';
import type { FindingResolutionStatus } from './types.js';

/** Higher sorts first; regressed Findings lead the queue. */
export function findingRegressionPriority(resolutionStatus: FindingResolutionStatus): number {
  return resolutionStatus === 'regressed' ? 1 : 0;
}

export { severityRank } from './severity.js';

/**
 * Stage for a Finding, derived from its builtin finding type.
 *
 * The store fail-closed validates that every persisted categoryKey is a builtin
 * type before this is called, so the lookup always resolves.
 */
export function findingStage(categoryKey: string): FindingStage {
  return builtinDiagnostic(categoryKey).stage;
}
