/** Project members as the inbox sees them: identities and display labels. */

export interface InboxMember {
  userId: string;
  name: string | null;
  email: string;
}

export interface InboxMemberDirectory {
  listMembers(projectId: string): Promise<InboxMember[]>;
}

export function inboxMemberLabel(member: Pick<InboxMember, 'name' | 'email'>): string {
  const name = member.name?.trim();
  return name && name.length > 0 ? name : member.email;
}

/** Display label for a comment author, matching the thread's author names. */
export function inboxActorLabel(
  actorType: string,
  actorId: string,
  members: readonly InboxMember[],
): string {
  if (actorType === 'user') {
    const member = members.find((candidate) => candidate.userId === actorId);
    return member ? inboxMemberLabel(member) : 'A teammate';
  }
  if (actorType === 'system') return 'Provon';
  if (actorType === 'api') return 'API';
  return 'A teammate';
}
