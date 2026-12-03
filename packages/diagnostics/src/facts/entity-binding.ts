import type { CompiledLexicon } from '../lexicon/types.js';
import { morphTokens } from './tokenize.js';
import { isRecord, singularize } from './util.js';

/**
 * Morphology-only normalized text form of an entity noun: lowercase, internal
 * hyphen/underscore/space removed, each part singularized. "T-Shirts",
 * "T-shirt", "t shirt" and "tshirt" all collapse to "tshirt". Source-agnostic
 * and table-free — it captures writing/inflection variants, not synonyms.
 */
export function normalizedEntityText(text: string): string {
  return morphTokens(text)
    .flatMap((token) => token.parts)
    .map((part) => singularize(part))
    .join('');
}

/** Objective evidence that a claim noun and a structured collection bind. */
export interface EntityBinding {
  evidence: string;
}

interface BindArgs {
  claimHead: string;
  claimSubject: readonly string[];
  collectionPath: readonly string[];
  collectionEntityKey: string;
  payload: unknown;
  lexicon: CompiledLexicon;
}

/**
 * Whether a count claim denotes the same entity set as a structured collection
 * in the same tool payload, with the objective evidence. Replaces literal
 * `entityKey === headNoun` equality, which fails whenever the claim uses a
 * natural name ("T-shirt") or a language-side synonym ("option") for a schema
 * collection ("variants").
 *
 * Three source-agnostic routes, strongest first:
 *  1. text identity — normalized(claim head) === normalized(collection key);
 *  2. name evidence — an ancestor record of the collection carries a
 *     name/title/label whose normalized text equals the claim head (a "T-shirt"
 *     claim binding to `{name:"T-Shirt", variants:{…}}`);
 *  3. collection-noun alias — the claim head/subject and the collection key
 *     match the same `collectionNoun` lexicon synonym group ("option"/"variant").
 */
export function bindClaimToCollection(args: BindArgs): EntityBinding | null {
  const headText = normalizedEntityText(args.claimHead);
  const keyText = normalizedEntityText(args.collectionEntityKey);

  if (headText && headText === keyText) {
    return {
      evidence: `claim noun "${args.claimHead}" matches collection key "${args.collectionEntityKey}"`,
    };
  }

  const nameEvidence = nameEvidenceFor(args.payload, args.collectionPath, headText);
  if (nameEvidence) return { evidence: nameEvidence };

  const aliasEvidence = collectionNounAlias(args);
  if (aliasEvidence) return { evidence: aliasEvidence };

  return null;
}

const NAME_FIELDS = ['name', 'title', 'label', 'display_name', 'product_name'];

/**
 * Search the ancestor records that contain the collection (the payload root and
 * every prefix strictly above the collection) for a name/title/label whose
 * normalized text equals the claim head.
 */
function nameEvidenceFor(
  payload: unknown,
  collectionPath: readonly string[],
  claimText: string,
): string | null {
  if (!claimText) return null;
  const ancestors: Array<{ at: string[]; record: Record<string, unknown> }> = [];
  let node: unknown = payload;
  if (isRecord(node)) ancestors.push({ at: [], record: node });
  for (let i = 0; i < collectionPath.length - 1; i += 1) {
    if (!isRecord(node)) break;
    node = node[collectionPath[i]!];
    if (isRecord(node)) ancestors.push({ at: collectionPath.slice(0, i + 1), record: node });
  }
  for (const { at, record } of ancestors) {
    for (const field of NAME_FIELDS) {
      const value = record[field];
      if (typeof value === 'string' && normalizedEntityText(value) === claimText) {
        return `name evidence ${[...at, field].join('.')}="${value}"`;
      }
    }
  }
  return null;
}

/** Bind via the `collectionNoun` lexicon synonym group, including subject nouns. */
function collectionNounAlias(args: BindArgs): string | null {
  const keyGroup = aliasGroupFor(args.lexicon, args.collectionEntityKey);
  if (!keyGroup) return null;

  if (aliasGroupFor(args.lexicon, args.claimHead) === keyGroup) {
    return `collection-noun alias: claim "${args.claimHead}" and key "${args.collectionEntityKey}" are "${keyGroup}"`;
  }
  const subjectNoun = args.claimSubject.find(
    (noun) => aliasGroupFor(args.lexicon, noun) === keyGroup,
  );
  if (subjectNoun) {
    return `collection-noun alias: claim subject "${subjectNoun}" and key "${args.collectionEntityKey}" are "${keyGroup}"`;
  }
  return null;
}

/** The `collectionNoun` synonym-group id a collection noun belongs to. */
function aliasGroupFor(lexicon: CompiledLexicon, text: string): string | null {
  for (const cue of lexicon.cues('collectionNoun')) {
    if (new RegExp(`^(?:${cue.pattern.source})$`, 'i').test(text)) return cue.id;
  }
  return null;
}
