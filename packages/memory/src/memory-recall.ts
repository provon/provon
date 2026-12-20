import { MEMORY_KIND_LABELS, type MemoryKind } from './memory-kinds.js';

/**
 * Host-independent per-turn recall selection.
 *
 * The baseline layer is stable and order/importance curated; recall answers a
 * single question — "which memories are relevant to this turn's query?" — and
 * must be the same lexical ranking whether it runs locally in the dsh plugin
 * over the synced MEMORY.md entries or server-side over `MemoryRecord` rows for
 * the hook path. Keeping the scorer in `@provon/memory` makes the two delivery
 * paths semantically identical without a model call, network round-trip, or
 * embedding dependency.
 *
 * The score is a transparent IDF-weighted term overlap with field weights
 * (title/topics outrank body), a coverage term and an exact-phrase bonus. It is
 * deliberately deterministic so replay and tests are stable.
 */

/** Default number of recall entries handed to the budgeted renderer. */
export const MEMORY_RECALL_DEFAULT_LIMIT = 8;
/** Hard cap on recall candidates so a caller cannot request an unbounded block. */
export const MEMORY_RECALL_MAX_LIMIT = 20;

export interface MemoryRecallCandidate {
  kind: MemoryKind;
  content: string;
  title?: string | null;
  topics?: readonly string[] | null;
  /** Natural key used to dedupe against the baseline layer. */
  fingerprint?: string | null;
  id?: string | null;
  confidence?: number | null;
  updatedAt?: number | null;
}

export interface ScoredMemory<T extends MemoryRecallCandidate = MemoryRecallCandidate> {
  item: T;
  score: number;
}

interface RankedMemory<T extends MemoryRecallCandidate> extends ScoredMemory<T> {
  index: number;
}

/**
 * Tokenize text for lexical recall. Latin/number runs stay whole; Han runs are
 * expanded into unigrams plus adjacent bigrams so Chinese queries match without
 * word segmentation. Output is NFKC-normalized and lower-cased.
 */
export function tokenizeMemoryText(input: string): string[] {
  const text = input.normalize('NFKC').toLowerCase();
  const tokens: string[] = [];
  let latin = '';
  let cjk: string[] = [];

  const flushLatin = () => {
    if (latin) {
      tokens.push(latin);
      latin = '';
    }
  };
  const flushCjk = () => {
    if (cjk.length > 0) {
      for (const char of cjk) tokens.push(char);
      for (let i = 0; i + 1 < cjk.length; i += 1) tokens.push(cjk[i]! + cjk[i + 1]!);
      cjk = [];
    }
  };

  for (const char of text) {
    if (isCjkCodePoint(char)) {
      flushLatin();
      cjk.push(char);
    } else if (/[\p{L}\p{N}]/u.test(char)) {
      flushCjk();
      latin += char;
    } else {
      flushLatin();
      flushCjk();
    }
  }
  flushLatin();
  flushCjk();
  return tokens;
}

function isCjkCodePoint(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return (
    (code >= 0x3400 && code <= 0x4dbf) || // Extension A
    (code >= 0x4e00 && code <= 0x9fff) || // Unified Ideographs
    (code >= 0xf900 && code <= 0xfaff) // Compatibility Ideographs
  );
}

/**
 * Function words carry no selection signal and would otherwise match every
 * memory. IDF already down-weights ubiquitous terms, but removing them keeps
 * the coverage ratio meaningful for natural-language queries.
 */
const LATIN_STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'and',
  'or',
  'but',
  'if',
  'then',
  'than',
  'so',
  'because',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'am',
  'do',
  'does',
  'did',
  'doing',
  'have',
  'has',
  'had',
  'having',
  'can',
  'could',
  'should',
  'would',
  'will',
  'shall',
  'may',
  'might',
  'must',
  'to',
  'of',
  'in',
  'on',
  'at',
  'for',
  'with',
  'about',
  'from',
  'into',
  'onto',
  'over',
  'under',
  'between',
  'through',
  'by',
  'as',
  'it',
  'its',
  'this',
  'that',
  'these',
  'those',
  'i',
  'you',
  'he',
  'she',
  'we',
  'they',
  'me',
  'him',
  'her',
  'us',
  'them',
  'my',
  'your',
  'his',
  'our',
  'their',
  'what',
  'which',
  'who',
  'whom',
  'whose',
  'when',
  'where',
  'why',
  'how',
  'there',
  'here',
  'not',
  'no',
  'yes',
  'please',
  'help',
  'want',
  'need',
  'get',
  'got',
  'make',
  'made',
  'use',
  'used',
  'using',
  'up',
  'out',
]);

/** Single Han particles/function characters filtered from query unigrams. */
const CJK_STOP_CHARS = new Set([
  '的',
  '了',
  '是',
  '我',
  '你',
  '他',
  '她',
  '它',
  '们',
  '在',
  '和',
  '与',
  '及',
  '或',
  '都',
  '就',
  '也',
  '很',
  '还',
  '吗',
  '呢',
  '吧',
  '啊',
  '把',
  '被',
  '让',
  '给',
  '向',
  '从',
  '到',
  '对',
  '为',
  '以',
  '于',
  '上',
  '下',
  '中',
  '不',
  '有',
  '这',
  '那',
  '个',
  '些',
  '什',
  '么',
  '怎',
  '样',
  '如',
  '何',
  '可',
  '请',
  '帮',
  '要',
  '想',
  '会',
  '能',
  '去',
  '来',
  '说',
  '看',
]);

const CJK_STOP_WORDS = new Set([
  '我们',
  '你们',
  '他们',
  '她们',
  '它们',
  '这个',
  '那个',
  '这些',
  '那些',
  '什么',
  '怎么',
  '怎样',
  '如何',
  '为什么',
  '可以',
  '一下',
  '请问',
  '帮我',
  '需要',
]);

/** Query tokens that can discriminate memories (stopwords removed). */
function queryTerms(query: string): string[] {
  const terms: string[] = [];
  for (const token of tokenizeMemoryText(query)) {
    if (LATIN_STOPWORDS.has(token)) continue;
    if (CJK_STOP_WORDS.has(token)) continue;
    if (token.length === 1 && CJK_STOP_CHARS.has(token)) continue;
    // A Han bigram built around a stop character is function-word noise.
    if (
      token.length === 2 &&
      isCjkCodePoint(token[0]!) &&
      (CJK_STOP_CHARS.has(token[0]!) || CJK_STOP_CHARS.has(token[1]!))
    ) {
      continue;
    }
    terms.push(token);
  }
  return [...new Set(terms)];
}

interface FieldSpec {
  text: string;
  weight: number;
}

interface DocumentIndex {
  item: MemoryRecallCandidate;
  index: number;
  /** Weighted, saturation-normalized term frequency across fields. */
  weightedTf: Map<string, number>;
  /** Every term appearing in any field (for document frequency). */
  terms: Set<string>;
  haystack: string;
}

function buildDocumentIndex(item: MemoryRecallCandidate, index: number): DocumentIndex {
  const fields: FieldSpec[] = [
    { text: item.title ?? '', weight: 4 },
    { text: (item.topics ?? []).join(' '), weight: 2.5 },
    { text: item.content, weight: 1 },
    { text: MEMORY_KIND_LABELS[item.kind], weight: 0.5 },
  ];
  const weightedTf = new Map<string, number>();
  const terms = new Set<string>();
  for (const field of fields) {
    const counts = new Map<string, number>();
    for (const token of tokenizeMemoryText(field.text)) {
      counts.set(token, (counts.get(token) ?? 0) + 1);
      terms.add(token);
    }
    for (const [token, count] of counts) {
      // Saturate repeated occurrences so a long field does not dominate.
      const saturated = 1 + Math.log(count);
      weightedTf.set(token, (weightedTf.get(token) ?? 0) + field.weight * saturated);
    }
  }
  const haystack = fields
    .map((field) => field.text)
    .join(' ')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ');
  return { item, index, weightedTf, terms, haystack };
}

/**
 * Rank candidates by relevance to `query`. Returns only candidates with at
 * least one discriminating term match, highest score first. Ties break by
 * confidence, recency, then original order so results are deterministic.
 */
export function rankMemoriesForQuery<T extends MemoryRecallCandidate>(
  candidates: readonly T[],
  query: string,
): ScoredMemory<T>[] {
  const terms = queryTerms(query);
  if (terms.length === 0 || candidates.length === 0) return [];

  const docs = candidates.map((item, index) => buildDocumentIndex(item, index));
  const documentFrequency = new Map<string, number>();
  for (const doc of docs) {
    for (const term of doc.terms) {
      documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
    }
  }
  const total = docs.length;
  const phrase = query.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

  const ranked: RankedMemory<T>[] = [];
  docs.forEach((doc) => {
    let overlap = 0;
    let weighted = 0;
    for (const term of terms) {
      const tf = doc.weightedTf.get(term);
      if (!tf) continue;
      overlap += 1;
      const df = documentFrequency.get(term) ?? 1;
      const idf = Math.log(1 + total / (1 + df));
      weighted += idf * tf;
    }
    if (overlap === 0) return;

    const coverage = overlap / terms.length;
    let score = weighted + coverage * 1.2;
    if (phrase.length >= 3 && doc.haystack.includes(phrase)) score += 2;

    ranked.push({ item: doc.item as T, score, index: doc.index });
  });

  return ranked
    .sort(
      (a, b) =>
        b.score - a.score ||
        confidenceOf(b.item) - confidenceOf(a.item) ||
        updatedAtOf(b.item) - updatedAtOf(a.item) ||
        a.index - b.index,
    )
    .map(({ item, score }) => ({ item, score }));
}

function confidenceOf(item: MemoryRecallCandidate): number {
  return typeof item.confidence === 'number' && Number.isFinite(item.confidence)
    ? item.confidence
    : 0;
}

function updatedAtOf(item: MemoryRecallCandidate): number {
  return typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : 0;
}

export interface SelectRecallMemoriesOptions {
  /** Maximum entries to return (before character-budget rendering). */
  limit?: number;
  /** Fingerprints already delivered by the baseline layer; excluded to avoid
   *  repeating the same memory in both blocks. */
  excludeFingerprints?: ReadonlySet<string>;
}

/**
 * The single recall selection policy shared by every host: blank queries return
 * nothing, baseline fingerprints are removed, results are query ranked and
 * capped. The returned entries still need {@link renderMemoryInjection} with the
 * recall budget.
 */
export function selectRecallMemories<T extends MemoryRecallCandidate>(
  candidates: readonly T[],
  query: string | undefined | null,
  options: SelectRecallMemoriesOptions = {},
): T[] {
  const trimmed = query?.trim();
  if (!trimmed) return [];
  const limit = clampInteger(
    options.limit ?? MEMORY_RECALL_DEFAULT_LIMIT,
    1,
    MEMORY_RECALL_MAX_LIMIT,
  );
  const excluded = options.excludeFingerprints;
  const pool = excluded
    ? candidates.filter(
        (candidate) => !candidate.fingerprint || !excluded.has(candidate.fingerprint),
      )
    : [...candidates];
  return rankMemoriesForQuery(pool, trimmed)
    .slice(0, limit)
    .map((scored) => scored.item);
}

function clampInteger(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}
