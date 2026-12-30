import { inboxMemberLabel, type InboxMember } from './inbox-members.js';

/**
 * `@Label` mentions in task comments, shared by comment rendering and inbox
 * notification recipients. Labels are project member display names; `@all`
 * addresses every project member.
 */

export interface InboxMentionSpan {
  start: number;
  end: number;
  text: string;
}

const MENTION_PREFIX = '(^|[^A-Za-z0-9._%+@-])';
const MENTION_SUFFIX = '(?=$|[\\s.,!?;:，。！？；：、)\\]}"\'])';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Positions of known `@Label` mentions in text, longest labels first. */
export function inboxMentionSpans(text: string, labels: readonly string[]): InboxMentionSpan[] {
  if (!text) return [];
  const known = [
    ...new Set(labels.map((label) => label.trim()).filter((label) => label.length > 0)),
  ].sort((left, right) => right.length - left.length);
  if (known.length === 0) return [];
  const pattern = new RegExp(
    `${MENTION_PREFIX}@(${known.map(escapeRegExp).join('|')})${MENTION_SUFFIX}`,
    'gi',
  );
  const spans: InboxMentionSpan[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const prefix = match[1] ?? '';
    const label = match[2] ?? '';
    const start = match.index + prefix.length;
    const end = start + 1 + label.length;
    spans.push({ start, end, text: text.slice(start, end) });
  }
  return spans;
}

export function inboxBodyMentionsAll(text: string): boolean {
  if (!text) return false;
  return new RegExp(`${MENTION_PREFIX}@all${MENTION_SUFFIX}`, 'i').test(text);
}

/** Project members addressed by `@Label` or `@all` in a comment body. */
export function inboxMentionedMemberIds(text: string, members: readonly InboxMember[]): string[] {
  if (!text || members.length === 0) return [];
  if (inboxBodyMentionsAll(text)) {
    return [...new Set(members.map((member) => member.userId))].sort();
  }
  const idsByLabel = new Map<string, string[]>();
  for (const member of members) {
    const label = inboxMemberLabel(member).trim().toLowerCase();
    if (!label) continue;
    idsByLabel.set(label, [...(idsByLabel.get(label) ?? []), member.userId]);
  }
  const ids = new Set<string>();
  for (const span of inboxMentionSpans(text, [...idsByLabel.keys()])) {
    const label = span.text.slice(1).toLowerCase();
    for (const userId of idsByLabel.get(label) ?? []) ids.add(userId);
  }
  return [...ids].sort();
}
