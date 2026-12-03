import type { DiagnosticTrajectoryEvent } from '../trajectory/projection.js';

export interface ToolOperationFact {
  key: string;
  name: string;
  callId: string | null;
  call: DiagnosticTrajectoryEvent | null;
  result: DiagnosticTrajectoryEvent | null;
  arguments: unknown;
  value: unknown;
}

export interface AssistantClaimFact {
  event: DiagnosticTrajectoryEvent;
  text: string;
}

export interface StatePreconditionFact {
  sourceEvent: DiagnosticTrajectoryEvent;
  action: string;
  field: string;
  allowedValue: string;
}

export interface StructuredCountContradiction {
  operation: ToolOperationFact;
  claim: AssistantClaimFact;
  claimedCount: number;
  observedCount: number;
  claimedEntity: string;
  actualEntity: string;
  actualCollectionPath: string;
  claimedFilter: string | null;
  actualFilter: string | null;
  /** Member-level predicate the observed count applies, or null for the full cardinality. */
  actualMemberFilter: MemberFilter | null;
  /**
   * The claim carried an in-sentence filter predicate ("for color red", "with
   * status pending") the chosen array does not expose as a record field, so the
   * filtered subset cannot be re-counted. Such a candidate must not auto-promote:
   * the detector routes it to semantic confirmation instead.
   */
  filterUnresolved: boolean;
  /**
   * The claim enumerates concrete member identifiers (order ids, ticket ids,
   * SKUs) and every one of them is present inside the observed collection. The
   * claimed count then describes a *subset* the agent selected out of the full
   * collection - it is not a cardinality contradiction with the array length.
   * A count that names N members drawn from an M-element array (N <= M) cannot
   * be proven deterministically to be a misread, so it must route to semantic
   * confirmation rather than auto-promoting. The "all members present" gate is
   * what keeps a genuine misread (an enumerated member absent from the result)
   * out of this bucket.
   */
  subsetEnumerated: boolean;
  /** Objective evidence that the claim's entity noun denotes this collection. */
  entityBindingEvidence: string;
}

export interface UnavailableReferenceUse {
  operation: ToolOperationFact;
  observedIn: ToolOperationFact;
  reference: string;
}

export interface StatePreconditionViolation {
  operation: ToolOperationFact;
  observedIn: ToolOperationFact;
  precondition: StatePreconditionFact;
  entityId: string;
  observedValue: string;
}

export interface ConversationFacts {
  operations: ToolOperationFact[];
  claims: AssistantClaimFact[];
  statePreconditions: StatePreconditionFact[];
}

export interface MemberFilter {
  /** Member field tested per record (e.g. an availability field). */
  field: string;
  equals: unknown;
}

export interface StructuredCount {
  /** Real, addressable container path this count is computed over. */
  path: string[];
  count: number;
  // The filter predicate present in the tool call arguments (e.g.
  // `status=active`), or null when the call returned an unfiltered collection.
  // A claim whose filter hint disagrees with this must not bind: comparing an
  // unfiltered total against a filtered subset (or vice versa) is a false
  // contradiction.
  filterPredicate: string | null;
  /**
   * Member-level predicate applied inside the container (count records where
   * record[field] === equals), or null for the full container cardinality.
   */
  memberFilter: MemberFilter | null;
  entityKey: string;
  /** Shape of the container at `path`; 'none' for a prose (textual) count. */
  memberShape: 'array' | 'record_map' | 'none';
}

export interface EntityState {
  id: string;
  path: string[];
  fields: Record<string, string | number | boolean>;
  operation: ToolOperationFact;
}

// ---------------------------------------------------------------------------
// Lexicon-driven vocabulary
//
// The English noun/verb/field/role words and the only-if policy template are
// no longer hardcoded here: they are compiled once from the injected lexicon
// (see the `count*`, `entityAvailabilityField`, `referenceRoleWord`,
// `statePreconditionTemplate` tables in the lexicon defaults). This keeps the
// structured-fact layer configurable and free of a benchmark-specific
// vocabulary. Numeric word→int mapping stays in code because a value map cannot
// be expressed as a lexical alternation.
// ---------------------------------------------------------------------------

/** Join every cue source of a table into a single `(?:a|b|c)` alternation group. */
export interface FactVocabulary {
  textualCountRe: RegExp;
  countClaimRe: RegExp;
  availabilityFields: readonly string[];
  /** Adjective in a claim that requests only available members. */
  availabilityAdjectiveRe: RegExp;
  referenceRoleRe: RegExp;
  statePreconditionRes: readonly RegExp[];
}
