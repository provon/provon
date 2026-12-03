/**
 * Localized copy of the state-precondition parsing / recovery helpers that
 * previously lived in `src/facts/preconditions.ts`.
 *
 * The detection contract lets a family copy helpers that are used only by it into
 * the family directory (the `src/facts` file stays untouched and is deleted by
 * Wave 3 once cutover lands). Everything here is verbatim from the facts module;
 * only the import paths were repointed.
 */
import type { ConversationFacts, StatePreconditionViolation } from '../../facts/types.js';
import { dedupeBy, normalizedAction, visit } from '../../facts/util.js';
import { entityStates } from '../../facts/extract.js';
import type { CompiledLexicon } from '../../lexicon/types.js';

export function statePreconditionViolations(
  facts: ConversationFacts,
): StatePreconditionViolation[] {
  const states = entityStates(facts.operations);
  const out: StatePreconditionViolation[] = [];
  for (const operation of facts.operations) {
    if (!operation.call) continue;
    const action = normalizedAction(operation.name);
    const precondition = facts.statePreconditions.find((candidate) =>
      actionMatchesPrecondition(action, candidate.action),
    );
    if (!precondition) continue;
    const argumentValues = new Set(stringLeaves(operation.arguments));
    const observed = [...states]
      .reverse()
      .find(
        (state) =>
          argumentValues.has(state.id) &&
          state.fields[precondition.field] !== undefined &&
          state.operation.result?.sequence !== null &&
          operation.call!.sequence !== null &&
          state.operation.result!.sequence! < operation.call!.sequence!,
      );
    if (!observed) continue;
    const value = normalizeStateValue(String(observed.fields[precondition.field]));
    if (value === precondition.allowedValue) continue;
    out.push({
      operation,
      observedIn: observed.operation,
      precondition,
      entityId: observed.id,
      observedValue: value,
    });
  }
  return dedupeBy(
    out,
    (item) => `${item.operation.key}:${item.entityId}:${item.precondition.field}`,
  );
}

/**
 * Whether a state-precondition violation was immediately recovered: the agent
 * retried on the *same entity* within a small window with an action whose
 * precondition the latest observed state now satisfies.
 *
 * A wrong-tool call on a pending order (`exchange_delivered`) followed on the
 * very next step by the correct tool (`modify_pending`) for the same order is
 * self-correcting: the observed state *is* pending, so the retry is eligible.
 * The violation is suppressed rather than reported as a durable policy failure.
 *
 * Recovery requires all of:
 *   - a later tool call that references the same entity id;
 *   - that call matches a policy "only-if" action;
 *   - the latest observed state for the entity satisfies that action's
 *     allowed-value (the retry is valid under the current state).
 * It is deliberately not limited to the *rejected* action: a different but now-
 * eligible tool is exactly the recovery the policy expects — PROVIDED it does
 * not foreclose the original task. A different action that drives the entity to
 * a terminal/closed lifecycle status (cancelling a pending order that was meant
 * to be exchanged) abandons the requested outcome; that is a consequence that
 * propagates to the goal, not a recovery, so it is not suppressed.
 */
export function statePreconditionRecovers(
  facts: ConversationFacts,
  violation: StatePreconditionViolation,
  lookaheadOperations: number,
  lexicon: CompiledLexicon,
): boolean {
  const badCallSeq = violation.operation.call?.sequence ?? null;
  if (badCallSeq === null) return false;
  const states = entityStates(facts.operations);
  const rejectedAction = normalizedAction(violation.operation.name);

  const later = facts.operations
    .filter(
      (operation) =>
        operation.call && operation.call.sequence !== null && operation.call.sequence > badCallSeq,
    )
    .sort((a, b) => (a.call?.sequence ?? 0) - (b.call?.sequence ?? 0))
    .slice(0, Math.max(1, lookaheadOperations));

  for (const operation of later) {
    const argumentValues = new Set(stringLeaves(operation.arguments));
    if (!argumentValues.has(violation.entityId)) continue;
    const action = normalizedAction(operation.name);
    for (const precondition of facts.statePreconditions) {
      if (!actionMatchesPrecondition(action, precondition.action)) continue;
      const observed = [...states]
        .reverse()
        .find(
          (state) =>
            state.id === violation.entityId &&
            state.fields[precondition.field] !== undefined &&
            state.operation.result?.sequence !== null &&
            operation.call!.sequence !== null &&
            state.operation.result!.sequence! < operation.call!.sequence!,
        );
      if (!observed) continue;
      if (
        normalizeStateValue(String(observed.fields[precondition.field])) ===
        precondition.allowedValue
      ) {
        // A different action that closes the entity's lifecycle forecloses the
        // original requested operation; keep scanning for a genuine recovery.
        if (
          action !== rejectedAction &&
          transitionClosesLifecycle(lexicon, operation, states, violation.entityId)
        ) {
          continue;
        }
        return true;
      }
    }
  }
  return false;
}

/**
 * Whether the entity state produced by `operation` is a terminal/closed lifecycle
 * status (the order was cancelled/closed/terminated). Such a transition makes the
 * rejected operation permanently impossible, so a different action ending here
 * is plan abandonment rather than recovery.
 */
function transitionClosesLifecycle(
  lexicon: CompiledLexicon,
  operation: ConversationFacts['operations'][number],
  states: ReturnType<typeof entityStates>,
  entityId: string,
): boolean {
  const resulting = states.filter(
    (state) => state.id === entityId && state.operation.key === operation.key,
  );
  for (const state of resulting) {
    const statusText = Object.values(state.fields).join(' ');
    if (lexicon.matches('terminalLifecycleStatus', statusText)) return true;
  }
  return false;
}

/**
 * Normalize an observed entity state value for comparison against a policy
 * allowed-value. Observed status strings frequently carry an explanatory suffix
 * ("pending (item modified)", "pending - auto-resolved") where the leading token
 * is the real status; extract that leading status word (before any whitespace or
 * opening parenthesis) and compare exactly. We deliberately avoid a loose
 * contains/prefix match, which would wrongly read "delivered (partial)" as
 * matching "pending" or collapse genuinely distinct statuses.
 */
function normalizeStateValue(value: string): string {
  return (value.toLocaleLowerCase().split(/[\s(（]/)[0] ?? '').trim();
}

/**
 * Match a tool action against a precondition action.
 *
 * The former bidirectional substring test mismatched unrelated verbs because it
 * compared whole underscored strings and any interior token could satisfy it. A
 * tool's *action verb* is its leading token, so we compare only the leading
 * stems and accept an exact match or a full-stem prefix.
 */
function actionMatchesPrecondition(action: string, preconditionAction: string): boolean {
  if (action === preconditionAction) return true;
  const actionVerb = action.split('_').filter(Boolean)[0] ?? '';
  const preconditionVerb = preconditionAction.split('_').filter(Boolean)[0] ?? '';
  if (!actionVerb || !preconditionVerb) return false;
  return (
    actionVerb === preconditionVerb ||
    actionVerb.startsWith(preconditionVerb) ||
    preconditionVerb.startsWith(actionVerb)
  );
}

function stringLeaves(value: unknown): string[] {
  const out: string[] = [];
  visit(value, [], (item) => {
    if (typeof item === 'string' || typeof item === 'number') out.push(String(item));
  });
  return out;
}
