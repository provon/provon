import type { ProjectMember } from '@provon/api/workbench/api-types';
import type { AgentTaskComment } from '@provon/tasks/tasks';
import { describe, expect, it } from 'vitest';
import {
  activeMentionQuery,
  applyMention,
  assignRunInputs,
  filterMentionCandidates,
  insertMentionTrigger,
  mentionCandidatesFrom,
  splitTaskMentions,
  taskAttachmentUrl,
  taskThreadAuthor,
} from './task-thread';

function member(overrides: Partial<ProjectMember> = {}): ProjectMember {
  return {
    projectMembershipId: null,
    organizationMembershipId: 'org_member_1',
    userId: 'usr_1',
    email: 'alex@example.com',
    name: 'Alex Morgan',
    organizationRole: 'MEMBER',
    overrideRole: null,
    effectiveRole: 'MEMBER',
    isCurrentUser: false,
    capabilities: { assignableOverrideRoles: [], canClearOverride: false },
    ...overrides,
  };
}

describe('task thread mentions', () => {
  it('builds mention candidates from other project members', () => {
    const candidates = mentionCandidatesFrom([
      member({ userId: 'usr_me', email: 'me@example.com', name: 'Me', isCurrentUser: true }),
      member({ userId: 'usr_jane', email: 'jane@example.com', name: null }),
      member({ userId: 'usr_alex', email: 'alex@example.com', name: 'Alex Morgan' }),
    ]);

    expect(candidates).toEqual([
      { id: 'usr_alex', label: 'Alex Morgan', email: 'alex@example.com', initials: 'AM' },
      { id: 'usr_jane', label: 'jane@example.com', email: 'jane@example.com', initials: 'JE' },
    ]);
  });

  it('finds the @ token before the caret only at a word boundary', () => {
    expect(activeMentionQuery('Please ask @al', 14)).toEqual({
      start: 11,
      end: 14,
      query: 'al',
    });
    expect(activeMentionQuery('@', 1)).toEqual({ start: 0, end: 1, query: '' });
    expect(activeMentionQuery('请@al', 4)).toEqual({ start: 1, end: 4, query: 'al' });
    expect(activeMentionQuery('alex@example.com', 5)).toBeNull();
    expect(activeMentionQuery('ask @alex now', 13)).toBeNull();
    expect(activeMentionQuery('ask @alex', 4)).toBeNull();
  });

  it('filters candidates by name and email with label matches first', () => {
    const candidates = mentionCandidatesFrom([
      member({ userId: 'usr_alex', name: 'Alex Morgan', email: 'alex@example.com' }),
      member({ userId: 'usr_sam', name: 'Sam Lee', email: 'alex.mentor@example.com' }),
      member({ userId: 'usr_zoe', name: 'Zoe Chen', email: 'zoe@example.com' }),
    ]);

    expect(filterMentionCandidates(candidates, 'alex').map((candidate) => candidate.id)).toEqual([
      'usr_alex',
      'usr_sam',
    ]);
    expect(filterMentionCandidates(candidates, 'ZOE').map((candidate) => candidate.id)).toEqual([
      'usr_zoe',
    ]);
    expect(filterMentionCandidates(candidates, '')).toHaveLength(3);
    expect(filterMentionCandidates(candidates, 'nobody')).toEqual([]);
  });

  it('replaces the active token and keeps the caret after the mention', () => {
    const match = activeMentionQuery('Thanks @al, please check.', 10);
    expect(match).not.toBeNull();
    const applied = applyMention('Thanks @al, please check.', match!, 'Alex Morgan');

    expect(applied).toEqual({
      text: 'Thanks @Alex Morgan, please check.',
      caret: 19,
    });
    expect(
      applyMention('Thanks @al', activeMentionQuery('Thanks @al', 10)!, 'Alex Morgan'),
    ).toEqual({ text: 'Thanks @Alex Morgan ', caret: 20 });
  });

  it('inserts an @ trigger at the caret with spacing', () => {
    expect(insertMentionTrigger('Ask', 3, 3)).toEqual({ text: 'Ask @', caret: 5 });
    expect(insertMentionTrigger('Ask ', 4, 4)).toEqual({ text: 'Ask @', caret: 5 });
    expect(insertMentionTrigger('Ask now', 4, 7)).toEqual({ text: 'Ask @', caret: 5 });
  });

  it('highlights known project members in comment text', () => {
    const members = [
      member({ userId: 'usr_alex', name: 'Alex Morgan', email: 'alex@example.com' }),
      member({ userId: 'usr_jane', name: null, email: 'jane@example.com' }),
    ];

    expect(splitTaskMentions('Hi @Alex Morgan, ask @jane@example.com.', members)).toEqual([
      { text: 'Hi ', mention: false },
      { text: '@Alex Morgan', mention: true },
      { text: ', ask ', mention: false },
      { text: '@jane@example.com', mention: true },
      { text: '.', mention: false },
    ]);
    expect(splitTaskMentions('请@Alex Morgan，谢谢', members)).toEqual([
      { text: '请', mention: false },
      { text: '@Alex Morgan', mention: true },
      { text: '，谢谢', mention: false },
    ]);
    expect(splitTaskMentions('mail alex@example.com', members)).toEqual([
      { text: 'mail alex@example.com', mention: false },
    ]);
    expect(splitTaskMentions('No teammates here', [])).toEqual([
      { text: 'No teammates here', mention: false },
    ]);
  });

  it('resolves comment authors to project member identities', () => {
    const members = [
      member({ userId: 'usr_alex', name: 'Alex Morgan', email: 'alex@example.com' }),
    ];

    expect(taskThreadAuthor('user', 'usr_alex', members)).toEqual({
      label: 'Alex Morgan',
      detail: 'alex@example.com',
      initials: 'AM',
    });
    expect(taskThreadAuthor('user', 'usr_missing', members)).toEqual({
      label: 'Team',
      detail: 'usr_missing',
      initials: 'T',
    });
    expect(taskThreadAuthor('system', 'system', members).label).toBe('Provon');
    expect(taskThreadAuthor('api', 'key_1', members).label).toBe('API');
  });

  it('builds encoded project-scoped task attachment URLs', () => {
    expect(
      taskAttachmentUrl({
        projectId: 'project/1',
        taskId: 'task 1',
        attachmentId: 'attachment 1',
      }),
    ).toBe('/v1/projects/project%2F1/tasks/task%201/attachments/attachment%201');
  });

  it('assigns team follow-ups and change requests to the run they started', () => {
    const comment = (
      id: string,
      kind: AgentTaskComment['kind'],
      body: string,
      createdAt: number,
    ): AgentTaskComment => ({
      id,
      task_id: 'task_1',
      kind,
      author_type: 'user',
      author_id: 'usr_1',
      body,
      attachments: [],
      reply_to_comment_id: null,
      created_at: createdAt,
    });
    const runs = [
      { id: 'run_1', created_at: 100 },
      { id: 'run_2', created_at: 200 },
    ];
    const comments = [
      comment('c1', 'comment', 'Please also cover UTC+8.', 200),
      comment('c2', 'rejection', 'Add a regression test.', 300),
      comment('c3', 'comment', 'Looks good.', 250),
    ];

    const assigned = assignRunInputs([...runs].reverse(), comments);

    expect(assigned.get('run_1')).toBeUndefined();
    expect(assigned.get('run_2')?.map((item) => item.id)).toEqual(['c1']);
    expect(assigned.size).toBe(1);
  });
});
