import type { CompiledLexicon } from '../lexicon/types.js';
import type { ConversationFacts, StructuredCount, StructuredCountContradiction } from './types.js';
import type { FactVocabulary } from './types.js';
import { compileVocabulary } from './vocabulary.js';
import { arrayCollection, collectionCardinality, recordMapCollection } from './collections.js';
import { bindClaimToCollection, type EntityBinding } from './entity-binding.js';
import { stripMarkdownEmphasis } from './tokenize.js';
import {
  arrayAtPath,
  dedupeBy,
  isRecord,
  normalizedField,
  numberWord,
  singularize,
  tokens,
  visit,
} from './util.js';

export function structuredCountContradictions(
  facts: ConversationFacts,
  lexicon: CompiledLexicon,
): StructuredCountContradiction[] {
  const vocab = compileVocabulary(lexicon);
  const contradictions: StructuredCountContradiction[] = [];
  for (const claim of facts.claims) {
    const claimCount = countClaim(claim.text, vocab);
    const claimHint = claimFilterHint(claim.text);
    if (!claimCount) continue;
    const priorOperations = facts.operations
      .filter(
        (operation) =>
          operation.result?.sequence != null &&
          claim.event.sequence !== null &&
          operation.result.sequence < claim.event.sequence,
      )
      .sort(
        (a, b) =>
          (b.result?.sequence ?? Number.MIN_SAFE_INTEGER) -
          (a.result?.sequence ?? Number.MIN_SAFE_INTEGER),
      );
    const claimFilters = extractClaimFilters(claim.text);
    for (const operation of priorOperations) {
      const counts = structuredCounts(
        operation.value,
        vocab,
        toolFilterPredicate(operation.arguments),
      );
      // Subject identity: bind the claim's entity noun to a collection in the
      // same tool payload through morphology, a name/title value, or a
      // collection-noun alias — never an incidental path token. "2 orders" must
      // not bind to `payment_methods` or to a nested `items[]` of one order.
      const matching = bestCountForClaim({
        counts,
        headKey: claimCount.headKey,
        subject: claimCount.subject,
        memberFilterRequested: claimCount.memberFilterRequested,
        payload: operation.value,
        lexicon,
      });
      if (!matching) continue;
      const matchedCount = matching.count;
      // Filter-predicate compatibility against the tool-call's own filter args:
      // a claim that states an unfiltered total must not bind to a tool result
      // that was itself filtered (and vice versa).
      const factFilter = matchedCount.filterPredicate;
      const factHasFilter = Boolean(factFilter);
      const claimHasFilter = Boolean(claimHint);
      if (claimHasFilter !== factHasFilter) continue;
      if (claimHasFilter && factHasFilter && !factFilter!.includes(claimHint!)) continue;

      // In-sentence filter predicate ("for color red", "with status X"). When the
      // chosen array exposes that field, re-count the matching subset; comparing
      // the raw array length against a filtered claim manufactures contradictions.
      // When the field is absent we cannot resolve the filter, so the candidate
      // is flagged for semantic review rather than auto-promoted.
      let observedCount = matchedCount.count;
      let filterUnresolved = false;
      if (claimFilters.length > 0) {
        const records = membersForCount(operation.value, matchedCount).filter(isRecord);
        if (records.length === 0) {
          // The claim is explicitly filtered but the count's real members cannot
          // be enumerated (prose count / unlocatable container): fail closed
          // rather than compare the filtered claim against the whole total.
          filterUnresolved = true;
        } else {
          const resolvable = claimFilters.filter((f) =>
            records.some((record) => normalizedField(f.field) in record),
          );
          if (resolvable.length < claimFilters.length) {
            filterUnresolved = true;
          } else {
            const filtered = records.filter((record) =>
              resolvable.every((f) => {
                const actual = record[normalizedField(f.field)];
                return (
                  (typeof actual === 'string' || typeof actual === 'number'
                    ? String(actual).toLowerCase()
                    : '') === f.value
                );
              }),
            );
            // The claim's filtered subset exists in the result. If nothing
            // matches, the discrepancy is entity absence, not a cardinality
            // contradiction against the whole collection, so abstain here.
            if (filtered.length === 0) break;
            observedCount = filtered.length;
          }
        }
      }

      if (observedCount !== claimCount.count) {
        contradictions.push({
          operation,
          claim,
          claimedCount: claimCount.count,
          observedCount,
          claimedEntity: claimCount.subject.join(' '),
          actualEntity: matchedCount.entityKey,
          actualCollectionPath: matchedCount.path.join('.'),
          claimedFilter: claimHint,
          actualFilter: matchedCount.filterPredicate,
          actualMemberFilter: matchedCount.memberFilter,
          filterUnresolved,
          subsetEnumerated: subsetEnumeratedByMembers(claim.text, matchedCount, operation.value),
          entityBindingEvidence: matching.binding.evidence,
        });
      }
      break;
    }
  }
  return contradictions;
}

/**
 * Normalize the filter fields in a tool call's arguments into a stable
 * `key=value` signature ("status=open,type=bug"), so two calls with the same
 * selection can be compared. Non-filter fields and non-string values are
 * ignored.
 */
function toolFilterPredicate(args: unknown): string | null {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  const filterKeys = [
    'status',
    'state',
    'type',
    'category',
    'active',
    'is_active',
    'filter',
    'where',
  ];
  const parts: string[] = [];
  for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
    if (!filterKeys.includes(k) || typeof v !== 'string' || v === '') continue;
    parts.push(`${k}=${v.toLowerCase()}`);
  }
  return parts.length ? parts.sort().join(',') : null;
}

function claimFilterHint(text: string): string | null {
  const m = text.match(/\b(active|delivered|pending|completed|closed|failed)\b/i);
  return m ? m[1]!.toLowerCase() : null;
}

/**
 * Extract in-sentence filter predicates from a count claim: "for color red",
 * "with status pending", "by type X". Field names that are discourse words
 * ("for this user") are discarded so they never read as attribute filters.
 */
export function extractClaimFilters(text: string): Array<{ field: string; value: string }> {
  const out: Array<{ field: string; value: string }> = [];
  const stopFields = new Set(['this', 'that', 'your', 'my', 'the', 'a', 'an', 'it', 'which']);
  // Strip emphasis first ("for the color **red**"), then consume an optional
  // article ("for THE color red") so the field/value are read correctly.
  const normalized = stripMarkdownEmphasis(text);
  const re = /\b(?:for|with|by)\s+(?:(?:the|a|an)\s+)?([a-z][a-z_]{2,})\s+([a-z][a-z0-9]+)\b/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(normalized))) {
    const field = match[1]!.toLowerCase();
    const value = match[2]!.toLowerCase();
    if (stopFields.has(field)) continue;
    out.push({ field, value });
  }
  return out;
}

/**
 * Extract concrete member identifiers named in a claim: order ids, ticket ids,
 * SKUs. A member id must start with a letter, contain at least one digit, and be
 * at least four characters long, so pure counts ("2000") and common nouns
 * ("Bookshelf") never qualify. Benchmark-agnostic: any alphabetic-then-numeric
 * token is treated as a referenced entity member.
 */
function extractMemberIdentifiers(text: string): string[] {
  const out = new Set<string>();
  const re = /[A-Za-z][A-Za-z0-9_-]{3,}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const id = match[0].replace(/^[#@_-]+/, '').toLowerCase();
    if (!/\d/.test(id) || !/[a-z]/.test(id)) continue;
    out.add(id);
  }
  return [...out];
}

/**
 * True when the claim names concrete member identifiers and every one of them is
 * present as a leaf value inside the observed collection array. The claimed count
 * then selects a subset out of the collection rather than contradicting the
 * collection cardinality, so it cannot be auto-promoted as a misread. A claim
 * that names a member the result does NOT contain fails this check and keeps the
 * contradiction (that absence is itself the discrepancy).
 */
/**
 * Enumerate the member records a count is computed over. `path` always addresses
 * the real array or record-map container. Returns [] for a prose ('none') count
 * or when the container cannot be located.
 */
function membersForCount(root: unknown, count: StructuredCount): unknown[] {
  if (count.memberShape === 'none') return [];
  const container = arrayAtPath(root, count.path);
  if (Array.isArray(container)) return container;
  if (isRecord(container)) return Object.values(container);
  return [];
}

function subsetEnumeratedByMembers(
  claimText: string,
  count: StructuredCount,
  root: unknown,
): boolean {
  const claimIds = extractMemberIdentifiers(claimText);
  if (claimIds.length === 0) return false;
  const members = membersForCount(root, count);
  if (members.length === 0) return false;
  const haystack = members.map(stringLeavesOf).join(' ').toLowerCase();
  if (!haystack) return false;
  return claimIds.every((id) => haystack.includes(id));
}

/** Lowercased string/number leaves under one array element, for member-id lookup. */
function stringLeavesOf(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(stringLeavesOf).join(' ');
  if (isRecord(value)) return Object.values(value).map(stringLeavesOf).join(' ');
  return '';
}

/**
 * Counts rendered in natural-language tool output ("0 results for Tickets",
 * "5 records found"). These are still numeric, subject-bearing observations,
 * so they can be checked against an assistant count with high precision even
 * when the tool returned prose rather than a JSON payload.
 */
function textualCounts(value: unknown, vocab: FactVocabulary): StructuredCount[] {
  if (typeof value !== 'string') return [];
  const out: StructuredCount[] = [];
  const re = new RegExp(vocab.textualCountRe.source, 'gi');
  let match: RegExpExecArray | null;
  while ((match = re.exec(value)) !== null) {
    const count = Number(match[1]);
    const noun = match[2]!.toLowerCase();
    const subject = (match[3] ?? '').trim();
    out.push({
      path: tokens(`${subject} ${noun}`),
      count,
      filterPredicate: null,
      memberFilter: null,
      entityKey: singularize(subject || noun),
      memberShape: 'none',
    });
  }
  return dedupeBy(out, (item) => `${item.path.join('.')}:${item.count}`);
}

export function structuredCounts(
  value: unknown,
  vocab: FactVocabulary,
  filterPredicate: string | null = null,
): StructuredCount[] {
  const availabilityFields = vocab.availabilityFields;
  const hasAvailability = (record: Record<string, unknown>): boolean =>
    availabilityFields.some((field) => field in record);

  // Emit, for one member container, both the full cardinality and (when every
  // member is a record exposing an availability field) an availability count
  // expressed as a member-level predicate — never a synthetic path segment.
  const pushMemberCounts = (
    out: StructuredCount[],
    args: {
      path: string[];
      members: readonly unknown[];
      cardinality: number;
      entityKey: string;
      shape: 'array' | 'record_map';
    },
  ): void => {
    const { path, members, cardinality, entityKey, shape } = args;
    out.push({
      path,
      count: cardinality,
      filterPredicate,
      memberFilter: null,
      entityKey,
      memberShape: shape,
    });
    const records = members.filter(isRecord);
    if (records.length === members.length && records.some(hasAvailability)) {
      const field = availabilityFields.find((candidate) =>
        records.some((record) => candidate in record),
      );
      if (field) {
        out.push({
          path,
          count: records.filter((record) => record[field] === true).length,
          filterPredicate,
          memberFilter: { field, equals: true },
          entityKey,
          memberShape: shape,
        });
      }
    }
  };

  const out: StructuredCount[] = textualCounts(value, vocab);
  visit(value, [], (item, path) => {
    if (typeof item === 'string') {
      for (const count of textualCounts(item, vocab))
        out.push({ ...count, path: [...path, ...count.path] });
      return;
    }
    if (Array.isArray(item)) {
      // Collection cardinality (members by numeric index) is owned by
      // facts/collections.ts; the availability filter below stays vocabulary-bound.
      const collection = arrayCollection(path, item);
      pushMemberCounts(out, {
        path,
        members: item,
        cardinality: collectionCardinality(collection),
        entityKey: collection.entityKey,
        shape: 'array',
      });
      return;
    }
    // A single object whose fields are themselves records (e.g.
    // `{address1, address2, city}`) is NOT a count of items; it is one entity
    // with N sub-fields. recordMapCollection accepts only a genuine record map.
    if (!isRecord(item)) return;
    const map = recordMapCollection(path, item);
    if (!map) return;
    pushMemberCounts(out, {
      path,
      members: map.members.map((member) => member.record),
      cardinality: collectionCardinality(map),
      entityKey: map.entityKey,
      shape: 'record_map',
    });
  });
  return dedupeBy(
    out,
    (item) => `${item.path.join('.')}:${item.memberFilter?.field ?? 'all'}:${item.count}`,
  );
}

export function countClaim(
  text: string,
  vocab: FactVocabulary,
): {
  count: number;
  subject: string[];
  headKey: string;
  memberFilterRequested: boolean;
} | null {
  const match = text.match(vocab.countClaimRe);
  if (!match?.[1] || !match[2]) return null;
  const count = numberWord(match[1]);
  if (count === null) return null;
  const phrase = match[2];
  const subject = tokens(phrase);
  // A leading availability adjective (lexicon-bound) requests only available
  // members; strip it to find the head collection noun. Tokens keep hyphenated
  // compounds whole ("T-shirt") instead of truncating to "T".
  const leadAdjective = new RegExp(
    `^${vocab.availabilityAdjectiveRe.source.replace(/\\b/g, '')}\\s+`,
    'i',
  ).exec(phrase);
  const memberFilterRequested = Boolean(leadAdjective);
  const headPhrase = leadAdjective ? phrase.slice(leadAdjective[0].length) : phrase;
  const headNoun = tokens(headPhrase.trim())[0] ?? '';
  return {
    count,
    subject,
    headKey: singularize(headNoun.toLowerCase()),
    memberFilterRequested,
  };
}

interface BestCountArgs {
  counts: readonly StructuredCount[];
  headKey: string;
  subject: readonly string[];
  /** The claim requests only members satisfying a member-level predicate. */
  memberFilterRequested: boolean;
  payload: unknown;
  lexicon: CompiledLexicon;
}

function bestCountForClaim(
  args: BestCountArgs,
): { count: StructuredCount; binding: EntityBinding } | null {
  if (args.counts.length === 0 || !args.headKey) return null;
  const bound: Array<{ count: StructuredCount; binding: EntityBinding }> = [];
  for (const count of args.counts) {
    // Member-filter compatibility: an availability claim ("available N") must
    // bind to the filtered count and a total claim to the full cardinality; the
    // two share a path now, so the predicate — not path depth — distinguishes them.
    const hasMemberFilter = count.memberFilter !== null;
    if (args.memberFilterRequested !== hasMemberFilter) continue;
    const binding = bindClaimToCollection({
      claimHead: args.headKey,
      claimSubject: args.subject,
      collectionPath: count.path,
      collectionEntityKey: count.entityKey,
      payload: args.payload,
      lexicon: args.lexicon,
    });
    if (binding) bound.push({ count, binding });
  }
  // No bound collection: the claim names a different entity set than any
  // collection in the result. Never fall back to a loosely-related array — that
  // is how cross-collection coincidences ("2 orders" vs payment_methods) become
  // false positives. Among bound collections, the shallowest path wins.
  bound.sort((a, b) => a.count.path.length - b.count.path.length);
  return bound[0] ?? null;
}
