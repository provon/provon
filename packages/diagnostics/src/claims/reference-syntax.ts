/**
 * Text utilities used across provenance detectors.
 *
 * Path normalisation and sentence splitting were previously inlined in
 * individual detectors; centralising them ensures consistent behaviour when
 * comparing final-answer references against evidence text.
 */

/**
 * Options for {@link buildUrlRe}.
 */
export interface UrlReOptions {
  /** URL schemes to match. Defaults to http, https and ftp. */
  readonly protocols?: readonly ('http' | 'https' | 'ftp')[];
  /**
   * Additional characters that terminate a URL, beyond whitespace, quotes and
   * angle brackets. Goal prose often parenthesizes a URL (`(https://x.com)`),
   * so the intent-plan detector adds `)` here rather than keeping a second,
   * divergent URL regex.
   */
  readonly extraStopChars?: readonly string[];
  /** Regex flags (default `gi`). */
  readonly flags?: string;
}

/**
 * Build a URL regex. The default {@link URL_RE} and
 * {@link freshUrlRe} are the default configuration; detectors that need a
 * narrower scheme set or extra terminating characters build from this factory
 * instead of maintaining a parallel regex.
 *
 * The match stops at whitespace / quotes / angle brackets (plus any
 * `extraStopChars`) and never ends on a bare `.`, so a trailing sentence period
 * is not captured.
 */
export function buildUrlRe(options: UrlReOptions = {}): RegExp {
  const { protocols = ['http', 'https', 'ftp'], extraStopChars = [], flags = 'gi' } = options;
  const stop = `\\s'"<>${extraStopChars.map(escapeForGroup).join('')}`;
  return new RegExp(`(?:${protocols.join('|')}):\\/\\/[^${stop}]+[^${stop}.]`, flags);
}

/**
 * Default URL regex used by every provenance detector.
 *
 * Previously grounding, unsupported-external-claim and
 * invention-of-new-information each carried a slightly different URL regex;
 * they now share this one. It matches http/https/ftp URLs, stops at
 * whitespace / quotes / angle brackets, and never ends on a bare `.` so a
 * trailing sentence period is not captured. The `g` flag is intended for
 * `matchAll`; use {@link freshUrlRe} when a detector needs an independent
 * `lastIndex`.
 */
export const URL_RE = buildUrlRe();

/** A fresh (independent-`lastIndex`) clone of {@link URL_RE}. */
export function freshUrlRe(): RegExp {
  return buildUrlRe();
}

/**
 * Build a ticket / identifier regex (e.g. `AB-123`, `ABC-DE-42`).
 *
 * Grounding and invention historically disagreed on the exact shape (`-\d+`
 * vs a stricter interior-segment form). Rather than keep two divergent magic
 * regexes, both now construct from this single factory and express their
 * difference through parameters. The default is the `-\d+` family; callers
 * that need the stricter multi-segment form pass options.
 */
export function buildIdentifierRe(
  options: {
    /** Minimum trailing digit count (default 1: matches `AB-1`). */
    readonly minTrailingDigits?: number;
    /** Allow interior `-SEGMENT` groups before the trailing number (default false). */
    readonly allowSegments?: boolean;
    /** Regex flags (default `gi`). */
    readonly flags?: string;
  } = {},
): RegExp {
  const { minTrailingDigits = 1, allowSegments = false, flags = 'gi' } = options;
  const segments = allowSegments ? '(?:-[A-Z0-9]+)*' : '';
  return new RegExp(`\\b[A-Z]{2,}${segments}-\\d{${minTrailingDigits},}\\b`, flags);
}

/** Escape a literal string for safe inclusion in a regex alternation group. */
function escapeForGroup(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Build a word-bounded file-reference regex from a list of producible
 * extensions (e.g. `report.pdf`, `src/index.ts`). Capture group 1 is the whole
 * reference.
 *
 * The extension list is one source fed to both the artifact-production and
 * intent-alignment rules through `settings.artifactReferences`.
 */
export function buildFileReferenceRe(extensions: readonly string[]): RegExp {
  const extGroup = extensions.map(escapeForGroup).join('|');
  return new RegExp(`\\b([\\w./-]+\\.(?:${extGroup}))\\b`, 'gi');
}

const SENTENCE_SPLIT_RE = /\n+|(?:^|\n)\s*[-*]\s+|(?<=[.!?;。！？；])\s+/u;

/** Split text into sentence/segment strings, trimming whitespace and bullet markers. */
export function splitSentences(value: string): string[] {
  return value
    .split(SENTENCE_SPLIT_RE)
    .map((segment) => segment.trim().replace(/^[-*]\s+/, ''))
    .filter((segment) => segment.length > 0);
}
