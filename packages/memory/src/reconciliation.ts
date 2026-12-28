import {
  parseMemoryExtraction,
  readExtractionPayload,
  type MemoryExtractionCandidate,
} from './extraction.js';
import { isMemoryKind } from './memory-kinds.js';
import { MEMORY_CITATION_MAX_COUNT, type MemoryCitation } from './memory-record.js';

/**
 * Memory reconciliation ops: the model proposes, code validates and applies.
 *
 * Reconciliation aligns the active project memory library with new conversation
 * evidence. It has only two verbs — `create` a grounded missing/corrected
 * statement and `archive` an active memory (duplicate with `duplicateOf`, or
 * superseded/wrong with citation support). Corrections are archive + create;
 * there is no in-place rewrite and no delete. This module is pure boundary
 * parsing; the API executor performs snapshot, grounding and persistence checks.
 */

export const MEMORY_ARCHIVE_REASONS = ['duplicate', 'superseded', 'wrong'] as const;
export type MemoryArchiveReason = (typeof MEMORY_ARCHIVE_REASONS)[number];

export function isMemoryArchiveReason(value: unknown): value is MemoryArchiveReason {
  return typeof value === 'string' && (MEMORY_ARCHIVE_REASONS as readonly string[]).includes(value);
}

/** Hard caps for one reconciliation run. */
export const MEMORY_RECONCILIATION_MAX_OPERATIONS = 20;
export const MEMORY_RECONCILIATION_MAX_CREATES = 10;
export const MEMORY_RECONCILIATION_MAX_ARCHIVES = 10;
/** Share of the active snapshot one run may archive, keeping the floor at one op. */
export const MEMORY_RECONCILIATION_MAX_ARCHIVE_SHARE = 0.25;

export interface MemoryArchiveOperation {
  op: 'archive';
  memoryId: string;
  reason: MemoryArchiveReason;
  /** Required for `duplicate`: the active memory that keeps the fact. */
  duplicateOf?: string;
  /** Required for `superseded` / `wrong`: verbatim support from the new evidence. */
  citations?: MemoryCitation[];
}

export interface MemoryCreateOperation {
  op: 'create';
  candidate: MemoryExtractionCandidate;
}

export type MemoryReconciliationOperation = MemoryArchiveOperation | MemoryCreateOperation;

export interface RejectedMemoryReconciliationOperation {
  index: number;
  reasons: string[];
}

export interface ParsedMemoryReconciliationOperation {
  /** Position of this op in the model's raw ops array (for rejection reports). */
  index: number;
  operation: MemoryReconciliationOperation;
}

export interface ParsedMemoryReconciliation {
  operations: ParsedMemoryReconciliationOperation[];
  rejected: RejectedMemoryReconciliationOperation[];
}

export interface ParseMemoryReconciliationOptions {
  maxOperations?: number;
  maxCreates?: number;
  maxArchives?: number;
}

/**
 * Parse untrusted model output into validated reconciliation ops. Every `create`
 * reuses the extraction candidate contract; archive ops accept the mirror field
 * names `id` / `duplicateOf`, and citations must name a conversation because
 * reconciliation evidence spans many conversations.
 */
export function parseMemoryReconciliation(
  raw: unknown,
  options: ParseMemoryReconciliationOptions = {},
): ParsedMemoryReconciliation {
  const maxOperations = options.maxOperations ?? MEMORY_RECONCILIATION_MAX_OPERATIONS;
  const maxCreates = options.maxCreates ?? MEMORY_RECONCILIATION_MAX_CREATES;
  const maxArchives = options.maxArchives ?? MEMORY_RECONCILIATION_MAX_ARCHIVES;

  const payload = readExtractionPayload(raw);
  const list = reconciliationList(payload);
  const rejected: RejectedMemoryReconciliationOperation[] = [];
  const operations: ParsedMemoryReconciliationOperation[] = [];
  const accept = (index: number, operation: MemoryReconciliationOperation): void => {
    operations.push({ index, operation });
  };
  if (!list) {
    return {
      operations,
      rejected: [{ index: -1, reasons: ['response has no reconciliation ops array'] }],
    };
  }

  let creates = 0;
  let archives = 0;
  list.slice(0, maxOperations * 2).forEach((item, index) => {
    if (operations.length >= maxOperations) {
      rejected.push({ index, reasons: ['reconciliation operation cap reached'] });
      return;
    }
    const reasons: string[] = [];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      rejected.push({ index, reasons: ['operation is not an object'] });
      return;
    }
    const record = item as Record<string, unknown>;
    const op = record['op'];
    if (op === 'create') {
      if (creates >= maxCreates) {
        rejected.push({ index, reasons: ['create operation cap reached'] });
        return;
      }
      const candidate = parseCreateCandidate(record, reasons);
      if (!candidate) {
        rejected.push({ index, reasons });
        return;
      }
      creates += 1;
      accept(index, { op: 'create', candidate });
      return;
    }
    if (op === 'archive') {
      if (archives >= maxArchives) {
        rejected.push({ index, reasons: ['archive operation cap reached'] });
        return;
      }
      const archive = parseArchiveOperation(record, reasons);
      if (!archive) {
        rejected.push({ index, reasons });
        return;
      }
      archives += 1;
      accept(index, archive);
      return;
    }
    rejected.push({ index, reasons: [`op must be create or archive, got ${String(op)}`] });
  });

  return { operations, rejected };
}

function reconciliationList(payload: unknown): unknown[] | null {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    if (Array.isArray(record['ops'])) return record['ops'] as unknown[];
    if (Array.isArray(record['operations'])) return record['operations'] as unknown[];
  }
  return null;
}

function parseCreateCandidate(
  record: Record<string, unknown>,
  reasons: string[],
): MemoryExtractionCandidate | null {
  const { op: _op, ...candidateInput } = record;
  const parsed = parseMemoryExtraction([candidateInput], {
    conversationId: '',
    maxCandidates: 1,
  });
  if (parsed.accepted.length === 0) {
    for (const reason of parsed.rejected[0]?.reasons ?? ['invalid memory candidate']) {
      reasons.push(reason);
    }
    return null;
  }
  const candidate = parsed.accepted[0]!;
  if (!isMemoryKind(candidate.kind)) return null;
  if (candidate.citations.some((citation) => !citation.conversationId.trim())) {
    reasons.push('citations must name a conversationId');
    return null;
  }
  return candidate;
}

function parseArchiveOperation(
  record: Record<string, unknown>,
  reasons: string[],
): MemoryArchiveOperation | null {
  const memoryId = nonEmptyString(record['id'] ?? record['memoryId']);
  if (!memoryId) reasons.push('archive requires a memory id');
  const reason = record['reason'];
  if (!isMemoryArchiveReason(reason)) {
    reasons.push(`reason must be one of ${MEMORY_ARCHIVE_REASONS.join(', ')}`);
  }
  if (!memoryId || !isMemoryArchiveReason(reason)) return null;

  if (reason === 'duplicate') {
    const duplicateOf = nonEmptyString(record['duplicateOf']);
    if (!duplicateOf) {
      reasons.push('duplicate archive requires duplicateOf');
      return null;
    }
    if (duplicateOf === memoryId) {
      reasons.push('duplicateOf must name another memory');
      return null;
    }
    return { op: 'archive', memoryId, reason, duplicateOf };
  }

  const citations = parseArchiveCitations(record['citations'], reasons);
  if (!citations || citations.length === 0) return null;
  return { op: 'archive', memoryId, reason, citations };
}

function parseArchiveCitations(value: unknown, reasons: string[]): MemoryCitation[] | null {
  if (!Array.isArray(value) || value.length === 0) {
    reasons.push('this archive reason requires at least one citation');
    return null;
  }
  const citations: MemoryCitation[] = [];
  for (const entry of value.slice(0, MEMORY_CITATION_MAX_COUNT)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const conversationId = nonEmptyString(record['conversationId']);
    const evidenceRef = nonEmptyString(record['evidenceRef']);
    const excerpt = nonEmptyString(record['excerpt']);
    const traceId = nonEmptyString(record['traceId']);
    if (!conversationId || (!evidenceRef && !excerpt)) continue;
    citations.push({
      conversationId,
      ...(traceId ? { traceId } : {}),
      ...(evidenceRef ? { evidenceRef } : {}),
      ...(excerpt ? { excerpt } : {}),
    });
  }
  if (citations.length === 0) {
    reasons.push('citations need a conversationId and an evidenceRef or excerpt');
    return null;
  }
  return citations;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
