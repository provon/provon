/**
 * Append-only lifecycle audit for federated MCP server credentials.
 *
 * Every credential state transition — create, isolation test, cutover, pause,
 * resume, rotate, revoke — is recorded as one immutable event. Events deliberately
 * carry ONLY the facts needed to answer "who did what to which credential, and did it
 * succeed": no secret material, no request parameters, and no upstream result
 * bodies. The persistence layer (meta-store) appends rows; nothing here mutates
 * state or seals secrets.
 */

import { createPrefixedMcpId } from './identity/mcp-uuidv7.js';

/** Who triggered a lifecycle transition. */
export type McpCredentialAuditActorKind = 'user' | 'api_key' | 'system';

/** The lifecycle action recorded. */
export type McpCredentialAuditAction =
  | 'credential_created'
  | 'credential_tested'
  | 'credential_test_failed'
  | 'credential_promoted'
  | 'credential_paused'
  | 'credential_resumed'
  | 'credential_rotated'
  | 'credential_revoked';

/** Whether the recorded action succeeded or failed. */
export type McpCredentialAuditOutcome = 'succeeded' | 'failed';

export interface McpCredentialAuditActor {
  readonly kind: McpCredentialAuditActorKind;
  /** A user id, an API key id, or a system component name. */
  readonly ref: string;
}

export interface McpCredentialAuditEvent {
  readonly id: string;
  readonly organizationId: string;
  readonly projectId: string;
  readonly serverId: string;
  /** Null only for events that predate the credential row resolution. */
  readonly credentialId: string | null;
  readonly actor: McpCredentialAuditActor;
  readonly action: McpCredentialAuditAction;
  readonly outcome: McpCredentialAuditOutcome;
  readonly createdAt: number;
}

export const MCP_CREDENTIAL_AUDIT_ACTIONS: ReadonlySet<McpCredentialAuditAction> = new Set([
  'credential_created',
  'credential_tested',
  'credential_test_failed',
  'credential_promoted',
  'credential_paused',
  'credential_resumed',
  'credential_rotated',
  'credential_revoked',
]);

export const MCP_CREDENTIAL_AUDIT_OUTCOMES: ReadonlySet<McpCredentialAuditOutcome> = new Set([
  'succeeded',
  'failed',
]);

export const MCP_CREDENTIAL_AUDIT_ACTOR_KINDS: ReadonlySet<McpCredentialAuditActorKind> = new Set([
  'user',
  'api_key',
  'system',
]);

export function createMcpCredentialAuditId(): string {
  return createPrefixedMcpId('mcca');
}
