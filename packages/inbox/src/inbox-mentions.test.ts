import { describe, expect, it } from 'vitest';
import {
  inboxBodyMentionsAll,
  inboxMentionSpans,
  inboxMentionedMemberIds,
} from './inbox-mentions.js';

const members = [
  { userId: 'usr_alex', name: 'Alex Morgan', email: 'alex@example.test' },
  { userId: 'usr_jane', name: null, email: 'jane@example.test' },
  { userId: 'usr_sam', name: 'Sam Lee', email: 'sam@example.test' },
];

describe('inbox mentions', () => {
  it('finds known member labels at word boundaries, longest label first', () => {
    expect(
      inboxMentionSpans('Hi @Alex Morgan, ask @jane@example.test.', [
        'Alex',
        'Alex Morgan',
        'jane@example.test',
      ]),
    ).toEqual([
      { start: 3, end: 15, text: '@Alex Morgan' },
      { start: 21, end: 39, text: '@jane@example.test' },
    ]);
    expect(inboxMentionSpans('请@Alex Morgan，谢谢', ['Alex Morgan'])).toEqual([
      { start: 1, end: 13, text: '@Alex Morgan' },
    ]);
    expect(inboxMentionSpans('mail alex@example.test', ['Alex Morgan'])).toEqual([]);
  });

  it('resolves mentioned member ids, including duplicate display names', () => {
    expect(inboxMentionedMemberIds('@Alex Morgan please review', members)).toEqual(['usr_alex']);
    expect(inboxMentionedMemberIds('@jane@example.test take a look', members)).toEqual([
      'usr_jane',
    ]);
    expect(
      inboxMentionedMemberIds('@Alex Morgan and @sam lee', [
        ...members,
        { userId: 'usr_alex_2', name: 'Alex Morgan', email: 'alex2@example.test' },
      ]),
    ).toEqual(['usr_alex', 'usr_alex_2', 'usr_sam']);
    expect(inboxMentionedMemberIds('mail alex@example.test', members)).toEqual([]);
    expect(inboxMentionedMemberIds('@nobody', members)).toEqual([]);
  });

  it('treats @all as every project member', () => {
    expect(inboxBodyMentionsAll('Thanks @all!')).toBe(true);
    expect(inboxBodyMentionsAll('mail team@all.com')).toBe(false);
    expect(inboxMentionedMemberIds('@ALL heads up', members)).toEqual([
      'usr_alex',
      'usr_jane',
      'usr_sam',
    ]);
  });
});
