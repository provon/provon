/**
 * Upstream server credential model for the MCP tool gateway.
 *
 * A federated server reaches its upstream either anonymously (no credential row
 * exists — auth is *not required*) or with one or more sealed credentials.
 * Credentials are modeled as a small role set rather than a numeric priority:
 * exactly one active credential is the `primary` used on the outbound call path;
 * every other credential is a `backup` held for cutover after its own isolation
 * verification.
 *
 * This module is pure: it owns the credential kinds, the finite authentication
 * header whitelist, the role set, and the persisted `McpAuthStatus` axis. The
 * auth posture is NO LONGER derived from the credential set at read time — it is
 * a deliberately independent, persisted column on the server record that the
 * probe/lifecycle path writes explicitly. Sealing, persistence, and the atomic
 * primary switch live in the meta-store adapter.
 */

import { createPrefixedMcpId } from './identity/mcp-uuidv7.js';

/** How a credential's secret is carried. P0 ships only static secrets. */
export type McpServerCredentialKind = 'static_secret' | 'oauth2';

/**
 * Finite whitelist of outbound authentication methods a credential may apply.
 *
 * - `authorization_bearer` → `Authorization: Bearer <secret>`
 * - `x_api_key`            → `X-Api-Key: <secret>`
 *
 * Arbitrary header names are intentionally rejected: the outbound adapter must
 * never learn to inject a caller-supplied header name.
 */
export type McpCredentialAuthMethod = 'authorization_bearer' | 'x_api_key';

/**
 * Whether a credential is the active outbound identity or a held standby. There
 * is at most one *active* primary per server; a `backup` is promoted only after
 * its own isolation verification.
 */
export type McpCredentialRole = 'primary' | 'backup';

export const MCP_SERVER_CREDENTIAL_KINDS: ReadonlySet<McpServerCredentialKind> = new Set([
  'static_secret',
  'oauth2',
]);

export const MCP_CREDENTIAL_AUTH_METHODS: ReadonlySet<McpCredentialAuthMethod> = new Set([
  'authorization_bearer',
  'x_api_key',
]);

export const MCP_CREDENTIAL_ROLES: ReadonlySet<McpCredentialRole> = new Set(['primary', 'backup']);

export function isMcpServerCredentialKind(value: string): value is McpServerCredentialKind {
  return MCP_SERVER_CREDENTIAL_KINDS.has(value as McpServerCredentialKind);
}

export function isMcpCredentialAuthMethod(value: string): value is McpCredentialAuthMethod {
  return MCP_CREDENTIAL_AUTH_METHODS.has(value as McpCredentialAuthMethod);
}

export function isMcpCredentialRole(value: string): value is McpCredentialRole {
  return MCP_CREDENTIAL_ROLES.has(value as McpCredentialRole);
}

/**
 * Project the whitelisted auth method onto the concrete outbound header. The
 * secret is passed verbatim (the caller sealed/unsealed it); this never logs the
 * value.
 */
export function mcpCredentialAuthHeader(
  method: McpCredentialAuthMethod,
  secret: string,
): { readonly name: string; readonly value: string } {
  switch (method) {
    case 'authorization_bearer':
      return { name: 'Authorization', value: `Bearer ${secret}` };
    case 'x_api_key':
      return { name: 'X-Api-Key', value: secret };
  }
}

/**
 * The persisted authentication posture of a federated server, as an independent
 * axis on the server record — NOT a composite projection of the credential set.
 *
 * The connection-reachability axis (`McpServerConnectionStatus`), the per-credential
 * operational pause (`enabled`), and this axis are orthogonal facts the runtime
 * combines at call time. A write path owns each transition:
 *
 - `not_required` — anonymous discovery succeeded: the upstream accepts calls
 *   with no credential attached. (Default for a freshly registered server.)
 * - `missing`      — an anonymous call reached the upstream and it answered 401,
 *   i.e. auth IS required but no credential row is configured yet.
 * - `active`       — the primary credential verified successfully or an
 *   authenticated call succeeded; the outbound identity is trusted.
 * - `invalid`      — a configured credential was rejected upstream (401), so the
 *   current secret no longer authenticates.
 * - `revoked`      — the last remaining (primary) credential was revoked, leaving
 *   no identity to attach.
 *
 * Pause/resume are operational holds on a credential (`enabled`), NOT values of
 * this axis: pausing a primary does not reclassify the server as a different
 * auth posture, and the runtime simply stops attaching an identity while paused.
 */
export type McpAuthStatus = 'not_required' | 'missing' | 'active' | 'invalid' | 'revoked';

export const MCP_AUTH_STATUSES: ReadonlySet<McpAuthStatus> = new Set([
  'not_required',
  'missing',
  'active',
  'invalid',
  'revoked',
]);

export function isMcpAuthStatus(value: string): value is McpAuthStatus {
  return MCP_AUTH_STATUSES.has(value as McpAuthStatus);
}

/**
 * A server may be proxied on its auth axis only when its persisted auth posture
 * says it carries a trusted identity (`active`) or needs none (`not_required`).
 * `missing` / `invalid` / `revoked` must never surface tools or accept calls.
 */
export function mcpAuthStatusIsCallable(status: McpAuthStatus): boolean {
  return status === 'not_required' || status === 'active';
}

/** Upstream server credential row id: `mcp_cred_` prefix (underscores stripped during normalization). */
export function createMcpCredentialId(): string {
  return createPrefixedMcpId('mccr');
}
