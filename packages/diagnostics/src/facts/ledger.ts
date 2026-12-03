/**
 * Thin conversation ledger: facts extracted once per diagnosis and the proven
 * outcome-status contradictions.
 *
 * Ownership:
 *  - types            → ./ledger-model.js
 *  - build            → ./ledger-build.js
 *  - outcome status   → ./outcome-status.js
 *
 * The former append-only six-segment ledger (goal/plan/action/result/claim/
 * verification rows), state-diff / mechanical-proof / counterevidence-gate,
 * shadow telemetry, operation effects and predicate vocabulary were removed.
 */
export type { Ledger } from './ledger-model.js';

export { buildLedger } from './ledger-build.js';

export { findOutcomeStatusContradictions } from './outcome-status.js';
export type { OutcomeFieldMapping, OutcomeStatusContradiction } from './outcome-status.js';
