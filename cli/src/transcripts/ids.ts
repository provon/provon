/**
 * W3C trace/span identifiers derived from transcript content.
 *
 * This module stays a dependency-free transcript pure module: the boundary
 * check (scripts/checks/boundaries.ts) forbids third-party imports here so the
 * parsing/projection layer stays portable and self-contained. These digests are
 * W3C trace/span identifiers rather than prefixed business ids, so the FNV-1a
 * 64 routine is kept local. It is byte-identical to `fnv1a64Hex` from the
 * `fnv1a-64` package and iterates UTF-16 code units via `charCodeAt`.
 */
const FNV_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const UINT64_MASK = 0xffffffffffffffffn;

/**
 * W3C trace id (32 hex chars) derived from the transcript source and session
 * id. Two 64-bit halves are concatenated; the output stays stable for the same
 * source/session pair.
 */
export function deriveTranscriptTraceId(source: string, sessionId: string): string {
  const input = `${source}:${sessionId}`;
  return `${fnv1a64(`trace:0:${input}`)}${fnv1a64(`trace:1:${input}`)}`;
}

/**
 * Stable OTel `gen_ai.conversation.id` for a transcript source and the raw
 * host session id. Every parser (and the guard eval envelope, which must land
 * in the same conversation as the ingested trace) derives the id through this
 * one rule so the prefix can never drift between capture paths.
 */
export function transcriptConversationId(source: string, sessionId: string): string {
  return `${source}:${sessionId}`;
}

/** W3C span id (16 hex chars) derived from the supplied part list. */
export function deriveTranscriptSpanId(parts: readonly string[]): string {
  return fnv1a64(parts.join(':'));
}

/**
 * Canonical identity of one source record (one JSONL line). Host record ids
 * (Claude `uuid`, Codex item ids) are preferred; records without one get a
 * content-derived key so the same bytes map to the same id across processes
 * and across the guard-delta and trace-span projections.
 */
export function canonicalRecordKey(
  hostId: string | null | undefined,
  rawLine?: string | null,
): string {
  const id = typeof hostId === 'string' ? hostId.trim() : '';
  if (id) return id;
  return `h${fnv1a64(rawLine ?? '')}`;
}

/**
 * Canonical id of one projected item inside a source record. This is the exact
 * string used both as the transcript event id and as the guard delta entry id,
 * so the same record item is joinable across guard evaluation and Traces.
 * Text/message items use the bare record key (a record projects to one
 * collapsed message); multi-part items carry a stable kind + ordinal suffix.
 */
export function recordItemId(
  recordKey: string,
  part: 'reasoning' | 'tool-call' | 'tool-result',
  index: number,
): string {
  return `${recordKey}:${part}:${index}`;
}

/**
 * Host session id encoded in a transcript path. Each host lays out transcript
 * directories differently (`agent-transcripts/<id>/<id>.jsonl`, Copilot's
 * `session-state/<id>/events.jsonl`, Antigravity's `brain/<id>/...`, MiniMax's
 * `session_<base64url>` directory, Claude's `<id>.jsonl`). Both the parsers and
 * the guard conversation resolver go through this one rule so the two sides
 * can never infer different identities from the same file.
 */
export function transcriptSessionIdFromPath(
  source: string,
  filePath: string | undefined,
): string | null {
  if (!filePath) return null;
  const segments = filePath.split(/[\\/]/).filter((segment) => segment.length > 0);
  const basename = segments.at(-1) ?? '';
  const withoutExtension = basename.replace(/\.(?:jsonl|json)$/i, '');
  const segmentAfter = (marker: string, offset = 1): string | null => {
    const index = segments.indexOf(marker);
    if (index < 0) return null;
    const candidate = segments[index + offset];
    return candidate && candidate.length > 0 ? candidate : null;
  };
  if (source === 'cursor') {
    return segmentAfter('agent-transcripts') ?? nonGenericBasename(withoutExtension, 'transcript');
  }
  if (source === 'copilot') {
    return segmentAfter('session-state') ?? nonGenericBasename(withoutExtension, 'events');
  }
  if (source === 'antigravity') return segmentAfter('brain');
  if (source === 'kimi') return segmentAfter('sessions', 2);
  if (source === 'minimax') {
    const encodedSegment = segments.find((segment) => segment.includes('session_'));
    if (!encodedSegment) return null;
    const marker = encodedSegment.indexOf('session_');
    const encoded = encodedSegment.slice(marker + 'session_'.length);
    if (!encoded) return null;
    try {
      const decoded = Buffer.from(encoded, 'base64url').toString('utf8');
      if (decoded && /^[\x20-\x7E]+$/.test(decoded)) return decoded;
    } catch {
      /* fall through to raw segment */
    }
    return encoded;
  }
  return withoutExtension.length > 0 ? withoutExtension : null;
}

function nonGenericBasename(basename: string, genericName: string): string | null {
  return basename.length > 0 && basename !== genericName ? basename : null;
}

/** Render a fixed-width 16-character lowercase FNV-1a 64 hex digest. */
function fnv1a64(input: string): string {
  let hash = FNV_OFFSET_BASIS;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= BigInt(input.charCodeAt(index));
    hash = (hash * FNV_PRIME) & UINT64_MASK;
  }
  return hash.toString(16).padStart(16, '0');
}
