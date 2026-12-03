/**
 * Ingress tool gateway (external MCP client → Provon).
 *
 * The data-plane façade shared by both hosts: the Node runtime injects an
 * in-process implementation, and the standalone Cloudflare MCP Worker injects
 * its own. It composes catalog discovery, `evaluateMcpAccess`, the outbound
 * connection pool, and guardrails — the API layer sees only this narrowed
 * façade.
 *
 * Every inbound HTTP request opens exactly one {@link McpToolInvocationScope}.
 * The scope is the memoization boundary: settings, revision counters, the
 * authorization decision and per-tool resolution are read once per request and
 * reused across the ingress factory's tool registration and the eventual
 * `tools/call`, instead of being re-queried at each step.
 */

import type { McpCallToolOutput } from '@provon/mcp/connection-pool';
import type { McpPrincipal } from '@provon/mcp/policies';
import type { McpToolRecord } from '@provon/mcp/tools';

/** Per-request ingress identity the tool gateway adjudicates against. */
export interface McpToolCaller {
  projectId: string;
  organizationId: string;
  principal: McpPrincipal;
}

/**
 * The single tool set an inbound connection addresses. An external MCP client
 * always connects with `?mcp=<id>`, which selects either one federated server
 * or one built-in hosted tool set; narrowing the catalog query to that set is
 * what keeps the ingress path off the project-wide catalog scan.
 */
export type McpToolListFilter =
  | { kind: 'federationServer'; serverId: string }
  | { kind: 'hosted'; names: ReadonlySet<string> };

export interface McpToolInvocationScope {
  /**
   * Whether the project-wide MCP tool gateway master switch is on. The
   * management plane defaults this to true when no settings row exists. The
   * proxy short-circuits every request with a 503 when it is off, and the
   * scope itself gates every method so callers that bypass the proxy (the
   * Workbench playground) never reach tools either.
   */
  isEnabled(): Promise<boolean>;
  /**
   * Resolve the discoverable tool catalog for this principal: only invocable,
   * published tools inside the principal's authorized scope. The optional
   * filter narrows the read to one federated server or one hosted tool set.
   * Empty when the project-wide master switch is off.
   */
  listTools(filter?: McpToolListFilter): Promise<McpToolRecord[]>;
  /**
   * Resolve a single invocable tool for registration on the per-request MCP
   * server on the `tools/call` hot path. Returns null when the tool does not
   * exist, is not published, or the principal may not invoke it — the caller
   * then advertises no such tool and the SDK answers method-not-found.
   * The resolution is memoized and reused by {@link invokeTool}.
   */
  describeTool(toolName: string): Promise<McpToolRecord | null>;
  /**
   * Execute a tool. Re-checks authorization, publish state, and binding
   * version through the memoized resolution and rejects every call when the
   * project-wide master switch is off.
   */
  invokeTool(toolName: string, args: unknown): Promise<McpCallToolOutput>;
}

export interface McpToolGateway {
  /** Open the per-request invocation scope for one inbound principal. */
  scope(caller: McpToolCaller): McpToolInvocationScope;
}
