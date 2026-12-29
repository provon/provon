export type ObservabilityListScope = { kind: 'project' } | { kind: 'user'; userId: string };

export type ConversationListSource = { kind: 'remote'; scope: ObservabilityListScope };

export function userIdForScope(scope: ObservabilityListScope | undefined): string | null {
  return scope?.kind === 'user' ? scope.userId : null;
}
