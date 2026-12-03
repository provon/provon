/**
 * Project-level MCP tool gateway master switch.
 *
 * This is a single project-wide axis, independent of per-server `enabled` on
 * `McpServerRecord`: when it is off the whole MCP tool gateway is paused for the
 * project — the ingress advertises no tools and rejects every call, including
 * the in-process hosted (built-in) tools. Per-server and per-credential axes
 * are preserved; resuming the gateway restores them untouched.
 *
 * It carries no SQL, transport, or HTTP concerns — persistence lives in the
 * meta-store and the pause/resume routes in the API layer.
 */
export interface McpGatewaySettings {
  readonly projectId: string;
  /** Whether the MCP tool gateway serves tools for the project. */
  readonly enabled: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/**
 * The settings row is created lazily on the first pause. Its absence means the
 * gateway has never been paused, so it is on — the default projection used by
 * both the management and the data plane.
 */
export function defaultMcpGatewaySettings(
  projectId: string,
  now: number = Date.now(),
): McpGatewaySettings {
  return { projectId, enabled: true, createdAt: now, updatedAt: now };
}
