/**
 * Deterministic facts extracted from a diagnostic conversation and the checks
 * that consume them.
 */
export type { StatePreconditionViolation } from './types.js';
export { extractConversationFacts } from './extract.js';
export { structuredCountContradictions } from './counts.js';
export { unavailableReferenceUses } from './references.js';
export { statePreconditionViolations, statePreconditionRecovers } from './preconditions.js';
export type { FactCollection, FactMember, Qualifier } from './collections.js';
export { collectionCardinality, collectionEntityKey, normalizeCollections } from './collections.js';
export { buildLedger } from './ledger.js';
export type { Ledger } from './ledger.js';
