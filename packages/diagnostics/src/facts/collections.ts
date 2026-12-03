import { isRecord, normalizedField, singularize } from './util.js';

/**
 * Collection normalization — the single shape-recognition facts and the proof
 * kernel share.
 *
 * A tool result is walked once and its homogeneous collections are pulled out:
 *  - a JSON array becomes members addressed by numeric index;
 *  - an object whose values are themselves records becomes a record map addressed
 *    by key.
 *
 * A flat scalar object (`{address1, address2, city}`) is NOT a collection: it is
 * one entity with N sub-fields. Only record-valued entries count as members.
 */

/**
 * An in-sentence qualifier narrowing a collection to the members whose named
 * field equals a value. Distinct from a tool-call-level filter predicate: a
 * qualifier is attached to one proof predicate (e.g. "available variants")
 * rather than describing how the collection itself was fetched.
 */
export interface Qualifier {
  field: string;
  equals: string | number | boolean;
}

/** One member of a normalized collection, addressed by its within-collection key. */
export interface FactMember {
  /** Array index ("0", "1") or record-map key ("a", "b"). */
  key: string;
  /** The member record. Non-record array elements normalize to an empty record. */
  record: Record<string, unknown>;
}

/** A normalized homogeneous collection extracted from a tool result. */
export interface FactCollection {
  path: string[];
  entityKey: string;
  shape: 'array' | 'record_map';
  members: FactMember[];
}

/**
 * The collection noun for a path: the last non-numeric segment, singularized.
 * Identical to the historical factEntityKey so normalized collections bind to
 * the same claim head noun as the existing count checks.
 */
export function collectionEntityKey(path: readonly string[]): string {
  const noun = [...path].reverse().find((p) => p && !/^\d+$/.test(p));
  return noun ? singularize(noun) : 'unknown';
}

function arrayMembers(value: readonly unknown[]): FactMember[] {
  return value.map((member, index) => ({
    key: String(index),
    record: isRecord(member) ? member : {},
  }));
}

/**
 * Record-valued entries of an object, or null when the object holds no nested
 * records. Returning null (rather than an empty list) lets callers distinguish
 * "not a map" from "a map with zero members".
 */
export function recordMapMembers(value: Record<string, unknown>): FactMember[] | null {
  const recordEntries = Object.entries(value).filter(
    (entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]),
  );
  return recordEntries.length > 0 ? recordEntries.map(([key, record]) => ({ key, record })) : null;
}

/** Build the normalized array collection at `path` (members addressed by index). */
export function arrayCollection(
  path: readonly string[],
  value: readonly unknown[],
): FactCollection {
  return {
    path: [...path],
    entityKey: collectionEntityKey(path),
    shape: 'array',
    members: arrayMembers(value),
  };
}

/**
 * Build the normalized record-map collection at `path` (members by key), or
 * null when the object holds no nested records and so is not a map.
 */
export function recordMapCollection(
  path: readonly string[],
  value: Record<string, unknown>,
): FactCollection | null {
  const members = recordMapMembers(value);
  if (!members) return null;
  return { path: [...path], entityKey: collectionEntityKey(path), shape: 'record_map', members };
}

/**
 * The number of members in a collection. Without a qualifier this is the total
 * cardinality; with one, only members whose `normalizedField(field)` equals the
 * qualifier value count.
 */
export function collectionCardinality(collection: FactCollection, qualifier?: Qualifier): number {
  if (!qualifier) return collection.members.length;
  const field = normalizedField(qualifier.field);
  return collection.members.filter((member) => member.record[field] === qualifier.equals).length;
}

/**
 * Normalize every array and record-map collection reachable in a structured
 * value. Arrays are addressed by numeric index; record maps (objects whose
 * values are records) by key.
 *
 * Documented extension point: this recognizes shape inside a single payload.
 * Collections whose members are assembled across paginated tool calls can be
 * fed in externally later; the shape recognition stays source-agnostic.
 */
export function normalizeCollections(value: unknown): FactCollection[] {
  const out: FactCollection[] = [];
  collectInto(value, [], out);
  return out;
}

function collectInto(value: unknown, path: string[], out: FactCollection[]): void {
  if (Array.isArray(value)) {
    out.push(arrayCollection(path, value));
    value.forEach((item, index) => collectInto(item, [...path, String(index)], out));
    return;
  }
  if (!isRecord(value)) return;
  const map = recordMapCollection(path, value);
  if (map) out.push(map);
  for (const [key, child] of Object.entries(value)) collectInto(child, [...path, key], out);
}
