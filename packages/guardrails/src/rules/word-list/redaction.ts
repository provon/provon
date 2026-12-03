import type { WordListMatch } from './matches.js';
const REDACTION_TOKEN = '[redacted]';
/** Splices the fixed redaction token into `text`, right to left. */
export function redactWordList(text: string, matches: readonly WordListMatch[]): string {
  let redacted = text;
  for (const match of [...matches].sort((left, right) => right.start - left.start)) {
    redacted = redacted.slice(0, match.start) + REDACTION_TOKEN + redacted.slice(match.end);
  }
  return redacted;
}
