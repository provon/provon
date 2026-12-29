import type { ProjectMember } from '@provon/api/workbench/api-types';
import { apiUrl } from '$lib/api/origin';

export interface TaskMentionCandidate {
  id: string;
  label: string;
  email: string;
  initials: string;
}

export interface TaskMentionMatch {
  start: number;
  end: number;
  query: string;
}

export interface TaskMentionSegment {
  text: string;
  mention: boolean;
}

export interface TaskThreadAuthor {
  label: string;
  detail: string;
  initials: string;
}

export function taskAttachmentUrl(input: {
  projectId: string;
  taskId: string;
  attachmentId: string;
}): string {
  return apiUrl(
    `/v1/projects/${encodeURIComponent(input.projectId)}/tasks/${encodeURIComponent(input.taskId)}/attachments/${encodeURIComponent(input.attachmentId)}`,
  );
}

export function memberDisplayName(member: Pick<ProjectMember, 'name' | 'email'>): string {
  const name = member.name?.trim();
  return name && name.length > 0 ? name : member.email;
}

export function memberInitials(name: string | null, email: string): string {
  const source = (name?.trim() || email).trim();
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  return (
    parts
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? '')
      .join('') || 'U'
  );
}

export function mentionCandidatesFrom(members: readonly ProjectMember[]): TaskMentionCandidate[] {
  return members
    .filter((member) => !member.isCurrentUser)
    .map((member) => ({
      id: member.userId,
      label: memberDisplayName(member),
      email: member.email,
      initials: memberInitials(member.name, member.email),
    }))
    .sort(
      (left, right) =>
        left.label.localeCompare(right.label, undefined, { sensitivity: 'base' }) ||
        left.email.localeCompare(right.email),
    );
}

/** The `@…` token immediately before the caret, when it starts a word. */
export function activeMentionQuery(text: string, caret: number): TaskMentionMatch | null {
  const safeCaret = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, safeCaret);
  const match = /(^|[^A-Za-z0-9._%+@-])@([^\s@]*)$/.exec(before);
  if (!match) return null;
  const query = match[2] ?? '';
  return { start: safeCaret - query.length - 1, end: safeCaret, query };
}

export function filterMentionCandidates(
  candidates: readonly TaskMentionCandidate[],
  query: string,
): TaskMentionCandidate[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...candidates];
  return candidates
    .map((candidate) => {
      const label = candidate.label.toLowerCase();
      const email = candidate.email.toLowerCase();
      const rank = label.startsWith(needle)
        ? 0
        : label.includes(needle)
          ? 1
          : email.startsWith(needle)
            ? 2
            : email.includes(needle)
              ? 3
              : -1;
      return { candidate, rank };
    })
    .filter(({ rank }) => rank >= 0)
    .sort(
      (left, right) =>
        left.rank - right.rank ||
        left.candidate.label.localeCompare(right.candidate.label, undefined, {
          sensitivity: 'base',
        }),
    )
    .map(({ candidate }) => candidate);
}

export function applyMention(
  text: string,
  match: TaskMentionMatch,
  label: string,
): { text: string; caret: number } {
  const before = text.slice(0, match.start);
  const after = text.slice(match.end);
  const trailing = after.length === 0 || /^[\p{L}\p{N}_]/u.test(after) ? ' ' : '';
  const token = `@${label}${trailing}`;
  return { text: `${before}${token}${after}`, caret: before.length + token.length };
}

export function insertMentionTrigger(
  text: string,
  start: number,
  end: number,
): { text: string; caret: number } {
  const safeStart = Math.max(0, Math.min(start, text.length));
  const safeEnd = Math.max(safeStart, Math.min(end, text.length));
  const before = text.slice(0, safeStart);
  const after = text.slice(safeEnd);
  const spacer = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
  const insertion = `${spacer}@`;
  return {
    text: `${before}${insertion}${after}`,
    caret: before.length + insertion.length,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Split comment text into plain and highlighted `@Member` segments. */
export function splitTaskMentions(
  text: string,
  members: readonly ProjectMember[],
): TaskMentionSegment[] {
  if (!text) return [];
  const labels = [
    ...new Set(
      members.map((member) => memberDisplayName(member).trim()).filter((label) => label.length > 0),
    ),
  ].sort((left, right) => right.length - left.length);
  if (labels.length === 0) return [{ text, mention: false }];

  const pattern = new RegExp(
    `(^|[^A-Za-z0-9._%+@-])@(${labels.map(escapeRegExp).join('|')})(?=$|[\\s.,!?;:，。！？；：、)\\]}"'])`,
    'gi',
  );
  const segments: TaskMentionSegment[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const prefix = match[1] ?? '';
    const label = match[2] ?? '';
    const start = match.index + prefix.length;
    const end = start + 1 + label.length;
    if (start > cursor) segments.push({ text: text.slice(cursor, start), mention: false });
    segments.push({ text: text.slice(start, end), mention: true });
    cursor = end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), mention: false });
  return segments.length > 0 ? segments : [{ text, mention: false }];
}

export function taskThreadAuthor(
  authorType: string,
  authorId: string,
  members: readonly ProjectMember[],
): TaskThreadAuthor {
  if (authorType === 'user') {
    const member = members.find((candidate) => candidate.userId === authorId);
    if (member) {
      return {
        label: memberDisplayName(member),
        detail: member.email,
        initials: memberInitials(member.name, member.email),
      };
    }
    return { label: 'Team', detail: authorId, initials: 'T' };
  }
  if (authorType === 'system') {
    return { label: 'Provon', detail: 'Automated', initials: 'P' };
  }
  if (!authorType) {
    return { label: 'Agent', detail: '', initials: 'A' };
  }
  return { label: 'API', detail: authorId, initials: 'API' };
}
