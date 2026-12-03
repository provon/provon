import type { McpUpstreamCredential } from '@provon/mcp/connection-pool';

/**
 * Assemble the outbound request headers for a resolved upstream auth header.
 *
 * Security invariants (mirrors the domain contract in `@provon/mcp`):
 *  - the inbound Bearer presented by the caller is NEVER forwarded upstream —
 *    only the resolved upstream header is injected;
 *  - the header value arrives fully resolved (`Authorization: Bearer …` or the
 *    raw `X-Api-Key` value), so this never re-derives a `Bearer ` prefix or
 *    guesses a header name;
 *  - a `null` credential means an anonymous upstream call: NO auth header is
 *    set (and in particular no empty `Authorization`);
 *  - the secret itself never appears in spans, logs, or error messages.
 *
 * Upstream auth methods supported by this MVP are static header secrets only.
 * OAuth2 client-credentials, OBO (on-behalf-of) and DCR (dynamic client
 * registration) are deliberately NOT implemented: they require a token cache,
 * refresh lifecycle and consent handling this host does not own. Any credential
 * that claims such a method must be rejected here, never half-wired.
 */
export function buildOutboundHeaders(credential: McpUpstreamCredential): Record<string, string> {
  if (!credential) return {};
  const headerName = credential.headerName.trim();
  if (headerName.length === 0) {
    throw new Error('MCP upstream credential has an empty header name');
  }
  return { [headerName]: credential.headerValue };
}
