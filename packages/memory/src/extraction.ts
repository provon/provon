import { isMemoryKind, type MemoryKind } from './memory-kinds.js';
import {
  MEMORY_CITATION_MAX_COUNT,
  MEMORY_CONTENT_MAX_LENGTH,
  MEMORY_TITLE_MAX_LENGTH,
  MEMORY_TOPIC_MAX_COUNT,
  type MemoryCitation,
} from './memory-record.js';

/**
 * Boundary parsing and grounding for the extractor model output. The model is
 * untrusted: every candidate is structurally validated and must carry at least
 * one citation grounded in the supplied conversation evidence. This module is
 * pure and side-effect free; the API task handler invokes the model and calls
 * these functions.
 */

export interface MemoryExtractionCandidate {
  kind: MemoryKind;
  content: string;
  title: string | null;
  topics: string[];
  confidence: number;
  citations: MemoryCitation[];
}

export interface RejectedMemoryCandidate {
  index: number;
  reasons: string[];
}

export interface ParsedMemoryExtraction {
  accepted: MemoryExtractionCandidate[];
  rejected: RejectedMemoryCandidate[];
}

export interface ParseMemoryExtractionOptions {
  conversationId: string;
  /** Kinds the rule is allowed to write; defaults to every kind. */
  allowedKinds?: readonly MemoryKind[];
  /** Hard cap on accepted candidates from one response. */
  maxCandidates?: number;
}

/** Extracts the candidate array from a model response (object or JSON string). */
export function readExtractionPayload(raw: unknown): unknown {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const body = fenced ? (fenced[1] ?? trimmed) : trimmed;
    try {
      return JSON.parse(body);
    } catch {
      return null;
    }
  }
  return raw;
}

function candidateList(payload: unknown): unknown[] | null {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    if (Array.isArray(record['memories'])) return record['memories'] as unknown[];
    if (Array.isArray(record['candidates'])) return record['candidates'] as unknown[];
    if (Array.isArray(record['items'])) return record['items'] as unknown[];
  }
  return null;
}

export function parseMemoryExtraction(
  raw: unknown,
  options: ParseMemoryExtractionOptions,
): ParsedMemoryExtraction {
  const payload = readExtractionPayload(raw);
  const list = candidateList(payload);
  const rejected: RejectedMemoryCandidate[] = [];
  if (!list)
    return {
      accepted: [],
      rejected: [{ index: -1, reasons: ['response has no memory candidates array'] }],
    };

  const allowed = options.allowedKinds ? new Set(options.allowedKinds) : null;
  const max = options.maxCandidates ?? 100;
  const accepted: MemoryExtractionCandidate[] = [];

  list.slice(0, max * 2).forEach((item, index) => {
    const reasons: string[] = [];
    if (accepted.length >= max) return;
    if (!item || typeof item !== 'object') {
      rejected.push({ index, reasons: ['candidate is not an object'] });
      return;
    }
    const record = item as Record<string, unknown>;

    const kind = record['kind'];
    if (!isMemoryKind(kind)) reasons.push('kind is not a known memory kind');
    else if (allowed && !allowed.has(kind))
      reasons.push(`kind '${kind}' is not allowed by this rule`);

    const content = typeof record['content'] === 'string' ? record['content'].trim() : '';
    if (content.length < 8) reasons.push('content is too short');
    if (content.length > MEMORY_CONTENT_MAX_LENGTH) reasons.push('content exceeds maximum length');

    const title =
      typeof record['title'] === 'string' && record['title'].trim()
        ? record['title'].trim().slice(0, MEMORY_TITLE_MAX_LENGTH)
        : null;

    const topics = normalizeTopics(record['topics']);
    const confidence = normalizeConfidence(record['confidence']);
    const citations = parseCitations(record['citations'], options.conversationId, reasons);

    if (reasons.length > 0) {
      rejected.push({ index, reasons });
      return;
    }
    if (!isMemoryKind(kind)) return; // narrowing for the accepted branch
    accepted.push({
      kind,
      content,
      title,
      topics,
      confidence,
      citations,
    });
  });

  return { accepted, rejected };
}

function normalizeTopics(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const topics: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const topic = entry.trim().slice(0, 80);
    const key = topic.toLowerCase();
    if (!topic || seen.has(key)) continue;
    seen.add(key);
    topics.push(topic);
    if (topics.length >= MEMORY_TOPIC_MAX_COUNT) break;
  }
  return topics;
}

function normalizeConfidence(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function parseCitations(
  value: unknown,
  conversationId: string,
  reasons: string[],
): MemoryCitation[] {
  if (!Array.isArray(value) || value.length === 0) {
    reasons.push('at least one citation is required');
    return [];
  }
  const citations: MemoryCitation[] = [];
  for (const entry of value.slice(0, MEMORY_CITATION_MAX_COUNT)) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const evidenceRef =
      typeof record['evidenceRef'] === 'string' && record['evidenceRef'].trim()
        ? record['evidenceRef'].trim()
        : undefined;
    const excerpt =
      typeof record['excerpt'] === 'string' && record['excerpt'].trim()
        ? record['excerpt'].trim()
        : undefined;
    const traceId =
      typeof record['traceId'] === 'string' && record['traceId'].trim()
        ? record['traceId'].trim()
        : undefined;
    const spanId =
      typeof record['spanId'] === 'string' && record['spanId'].trim()
        ? record['spanId'].trim()
        : undefined;
    if (!evidenceRef && !excerpt) continue;
    citations.push({
      conversationId:
        typeof record['conversationId'] === 'string' && record['conversationId'].trim()
          ? record['conversationId'].trim()
          : conversationId,
      ...(traceId ? { traceId } : {}),
      ...(spanId ? { spanId } : {}),
      ...(evidenceRef ? { evidenceRef } : {}),
      ...(excerpt ? { excerpt } : {}),
    });
  }
  if (citations.length === 0) reasons.push('citations must include an evidenceRef or excerpt');
  return citations;
}

/**
 * Deterministic grounding check for a citation against the conversation text.
 * Exact normalized containment is strongest; otherwise require a high token
 * overlap so minor model paraphrase/punctuation differences still pass.
 *
 * A citation without an excerpt can only be grounded by a real event reference:
 * when `evidenceEventIds` is supplied, its `evidenceRef` must identify one of
 * the rendered trajectory events. A bare non-empty ref is never sufficient.
 */
export function citationIsGrounded(
  citation: MemoryCitation,
  evidenceText: string,
  evidenceEventIds?: ReadonlySet<string>,
): boolean {
  if (!citation.excerpt) {
    return Boolean(citation.evidenceRef && evidenceEventIds?.has(citation.evidenceRef));
  }
  const haystack = normalizeForGrounding(evidenceText);
  const needle = normalizeForGrounding(citation.excerpt);
  if (needle.length < 8) return false;
  if (haystack.includes(needle)) return true;
  const needleTokens = tokenize(needle);
  if (needleTokens.length === 0) return false;
  const haystackTokens = new Set(tokenize(haystack));
  const matched = needleTokens.filter((token) => haystackTokens.has(token)).length;
  return matched / needleTokens.length >= 0.8;
}

export function candidateIsGrounded(
  candidate: MemoryExtractionCandidate,
  evidenceText: string,
  evidenceEventIds?: ReadonlySet<string>,
): boolean {
  return candidate.citations.some((citation) =>
    citationIsGrounded(citation, evidenceText, evidenceEventIds),
  );
}

function normalizeForGrounding(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

function tokenize(value: string): string[] {
  return value.split(/[^\p{L}\p{N}]+/u).filter((token) => token.length >= 2);
}
