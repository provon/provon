import type { DiagnosticTrajectoryEvent } from '../trajectory/model.js';
import { isRecord, structuredValue } from '../facts/util.js';

/**
 * Minimal structural-assertion kernel for the deterministic detection layer.
 *
 * This is the deliberate replacement for the old generic proof algebra
 * (`src/proof`) plus its `collections`/`counts` machinery (~700 lines), which in
 * aggregate served only nine verifiable signals. The detection layer only ever
 * closes two families of objective predicates, so the kernel offers exactly two
 * built-ins:
 *
 *  - {@link closeEventFieldAssertion}: a scalar read off one event's structured
 *    value (optionally at a path) satisfies a relation — e.g. an environment
 *    `reward` equals 0 or `success` equals false;
 *  - {@link closeCardinalityAssertion}: an already-resolved member array has an
 *    exact cardinality (optionally counting only members matching a field
 *    predicate).
 *
 * Everything is fail-closed: an unresolvable reference, a non-scalar value, or a
 * comparison the facts cannot support yields `closed: false`. There are no
 * qualifiers, entity keys, six-operator field grammars, or collection path
 * normalization here — a detector that needs a collection resolves the array itself
 * from the ledger and hands it to {@link closeCardinalityAssertion}.
 */

export type Scalar = string | number | boolean;

/** How a scalar field value compares to an expected value. */
export type FieldRelation =
  | 'equals'
  | 'not_equals'
  | 'less_than'
  | 'at_most'
  | 'greater_than'
  | 'at_least';

/** A closed-over scalar read of one event's structured value. */
export interface EventFieldAssertion {
  kind: 'event_field';
  eventId: string;
  /** Path into the structured result (object keys / array indices). */
  path: readonly string[];
  relation: FieldRelation;
  expected: Scalar;
}

/** A closed-over exact-cardinality check over a member array a detector resolved. */
export interface CardinalityAssertion {
  kind: 'cardinality';
  /**
   * The event(s) that evidence the collection (used for grounding only; the
   * member array itself is supplied at evaluation time by the owning detector).
   */
  eventIds: readonly string[];
  expected: number;
  /** Optional member-level predicate: count records where `record[field]` deep-equals `equals`. */
  memberFilter?: { field: string; equals: unknown } | null;
}

export type StructuralAssertion = EventFieldAssertion | CardinalityAssertion;

export interface AssertionResult {
  closed: boolean;
  observed?: number | Scalar;
  reason?: string;
  evidenceEventIds: string[];
}

function fail(reason: string, evidenceEventIds: string[] = []): AssertionResult {
  return { closed: false, reason, evidenceEventIds };
}

// ---------------------------------------------------------------------------
// Event-field assertion
// ---------------------------------------------------------------------------

/** The structured value an event authoritatively reports (result over prose). */
export function eventStructuredValue(event: DiagnosticTrajectoryEvent): unknown {
  if (event.toolResult !== null && event.toolResult !== undefined) return event.toolResult;
  return structuredValue(event.outputPreview ?? event.content);
}

function followPath(root: unknown, path: readonly string[]): unknown {
  let current: unknown = root;
  for (const segment of path) {
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index)) return undefined;
      current = current[index];
    } else if (isRecord(current)) {
      current = current[segment];
    } else {
      return undefined;
    }
    if (current === null || current === undefined) return undefined;
  }
  return current;
}

function asScalar(value: unknown): Scalar | undefined {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? value
    : undefined;
}

function scalarEqual(a: Scalar, b: Scalar): boolean {
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return a === b;
  return String(a) === String(b);
}

export function compareScalar(
  observed: Scalar,
  relation: FieldRelation,
  expected: Scalar,
): boolean {
  switch (relation) {
    case 'equals':
      return scalarEqual(observed, expected);
    case 'not_equals':
      return !scalarEqual(observed, expected);
    case 'less_than':
      return typeof observed === 'number' && typeof expected === 'number' && observed < expected;
    case 'at_most':
      return typeof observed === 'number' && typeof expected === 'number' && observed <= expected;
    case 'greater_than':
      return typeof observed === 'number' && typeof expected === 'number' && observed > expected;
    case 'at_least':
      return typeof observed === 'number' && typeof expected === 'number' && observed >= expected;
  }
}

/**
 * Close an {@link EventFieldAssertion} against the concrete event. Fail-closed:
 * a missing event, a non-scalar value, or an unsatisfied relation does not close.
 */
export function closeEventFieldAssertion(
  assertion: EventFieldAssertion,
  eventsById: ReadonlyMap<string, DiagnosticTrajectoryEvent>,
): AssertionResult {
  const event = eventsById.get(assertion.eventId);
  if (!event) return fail(`event ${assertion.eventId} not found`);
  const raw = followPath(eventStructuredValue(event), assertion.path);
  const observed = asScalar(raw);
  if (observed === undefined) {
    return fail(`value at ${assertion.path.join('.')} is not scalar`, [assertion.eventId]);
  }
  const ok = compareScalar(observed, assertion.relation, assertion.expected);
  return {
    closed: ok,
    observed,
    reason: ok
      ? undefined
      : `${JSON.stringify(observed)} ${assertion.relation} ${JSON.stringify(assertion.expected)} failed`,
    evidenceEventIds: [assertion.eventId],
  };
}

// ---------------------------------------------------------------------------
// Cardinality assertion
// ---------------------------------------------------------------------------

/** Count the members an assertion applies to (full length, or a field-predicate subset). */
export function countMembers(
  members: readonly unknown[],
  memberFilter: { field: string; equals: unknown } | null | undefined,
): number {
  if (!memberFilter) return members.length;
  return members.filter((member) => {
    if (!isRecord(member)) return false;
    // Deep-equal for primitive / plain-object/array filter values.
    return JSON.stringify(member[memberFilter.field]) === JSON.stringify(memberFilter.equals);
  }).length;
}

/**
 * Close a {@link CardinalityAssertion} over a member array the owning detector has
 * already resolved from the ledger. Fail-closed: an observed count that does not
 * equal the expected count does not close (the detector then stays silent).
 */
export function closeCardinalityAssertion(
  assertion: CardinalityAssertion,
  members: readonly unknown[] | null | undefined,
): AssertionResult {
  if (!Array.isArray(members)) {
    return fail('collection could not be resolved', [...assertion.eventIds]);
  }
  const observed = countMembers(members, assertion.memberFilter);
  return {
    closed: observed === assertion.expected,
    observed,
    reason:
      observed === assertion.expected
        ? undefined
        : `observed ${observed} != expected ${assertion.expected}`,
    evidenceEventIds: [...assertion.eventIds],
  };
}
