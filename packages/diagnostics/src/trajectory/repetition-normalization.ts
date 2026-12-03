/**
 * Normalize text before repetition/encoding analysis.
 *
 * A user-facing answer legitimately cites sources: the same phrase can appear in
 * the prose, inside a markdown link anchor, and URL-encoded in the link target.
 * Counting those textual forms as separate repetitions would flag ordinary
 * citation as "degenerate repetition". This folds a markdown link to its anchor
 * text and removes bare URLs, so one cited mention is counted once. It operates
 * on generic markdown/URL syntax, not on any task-specific vocabulary.
 *
 * Note: this normalization is intentionally applied only to genuine user-facing
 * answers. An internal action artifact's acted-query echo is analyzed verbatim
 * (it is the behavioral evidence that the run never produced an answer).
 */

const MARKDOWN_LINK_RE = /\[([^\]]*)\]\((?:https?:\/\/)?[^)\s]+[^)]*\)/g;
const BARE_URL_RE = /\bhttps?:\/\/[^\s)\]]+/gi;

export function normalizeForRepetition(text: string | null | undefined): string {
  if (!text) return '';
  // Fold markdown links to their anchor text first (the link target contains a
  // URL that must not then be stripped as if it were prose).
  let out = text.replace(MARKDOWN_LINK_RE, (_match, anchor: string) => ` ${anchor} `);
  // Remove any remaining bare URLs.
  out = out.replace(BARE_URL_RE, ' ');
  return out;
}
