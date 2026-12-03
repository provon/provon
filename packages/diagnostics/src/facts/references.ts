import type { CompiledLexicon } from '../lexicon/types.js';
import type { ConversationFacts, EntityState, UnavailableReferenceUse } from './types.js';
import type { FactVocabulary } from './types.js';
import { compileVocabulary } from './vocabulary.js';
import { entityStates } from './extract.js';
import { dedupeBy, normalizedField, visit } from './util.js';

export function unavailableReferenceUses(
  facts: ConversationFacts,
  lexicon: CompiledLexicon,
): UnavailableReferenceUse[] {
  const vocab = compileVocabulary(lexicon);
  // Group every availability observation by entity. An entity is only
  // "unavailable" for a later call when its *latest* pre-call observation says
  // so; an early `available=false` that was later corrected to `true` must not
  // keep flagging the entity as unavailable.
  const observations = new Map<string, EntityState[]>();
  for (const state of entityStates(facts.operations)) {
    const list = observations.get(state.id) ?? [];
    list.push(state);
    observations.set(state.id, list);
  }

  const availabilityFields = vocab.availabilityFields.map((field) => normalizedField(field));
  const isUnavailable = (state: EntityState): boolean =>
    availabilityFields.some((field) => state.fields[field] === false);

  const out: UnavailableReferenceUse[] = [];
  for (const operation of facts.operations) {
    if (!operation.call || operation.arguments === null) continue;
    const argumentValues = new Set(referenceArgumentValues(operation.arguments, vocab));
    for (const [id, states] of observations) {
      if (!argumentValues.has(id)) continue;
      const latest = states
        .filter(
          (state) =>
            state.operation.result?.sequence !== null &&
            operation.call!.sequence !== null &&
            state.operation.result!.sequence! < operation.call!.sequence!,
        )
        .sort(
          (a, b) => (b.operation.result!.sequence ?? 0) - (a.operation.result!.sequence ?? 0),
        )[0];
      if (!latest || !isUnavailable(latest)) continue;
      out.push({ operation, observedIn: latest.operation, reference: id });
    }
  }
  return dedupeBy(out, (item) => `${item.operation.key}:${item.reference}`);
}

function referenceArgumentValues(value: unknown, vocab: FactVocabulary): string[] {
  const out: string[] = [];
  visit(value, [], (item, path) => {
    if (typeof item !== 'string' && typeof item !== 'number') return;
    const role = [...path].reverse().find((part) => !/^\d+$/.test(part)) ?? '';
    if (!vocab.referenceRoleRe.test(role.replace(/_/g, ' '))) return;
    out.push(String(item));
  });
  return out;
}
