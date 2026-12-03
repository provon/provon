/**
 * Hosted Tools registry.
 *
 * Hosted tools are Provon-native, in-process, READ-ONLY capabilities surfaced
 * over MCP with `serverId = null`. They have no remote upstream and execute
 * inside the serving process (Node or the Worker isolate).
 *
 * The registry IS the allowlist: only tools explicitly registered here are ever
 * exposed. Nothing is wildcarded or inferred.
 *
 * Every executor receives the caller's execution context (project/org/principal)
 * so it can scope queries to the authorized project — no hardcoded closure data.
 */

import type { McpCallToolOutput } from '../connection-pool.js';
import type { McpPrincipal } from '../policies.js';

/** Per-call execution context supplied by the tool gateway on every hosted invoke. */
export interface McpToolExecutionContext {
  readonly projectId: string;
  readonly organizationId: string;
  readonly principal: McpPrincipal;
}

export interface HostedToolDescriptor {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  /**
   * Usable by a workspace user without an explicit MCP access policy: the tool
   * is listed and invocable out of the box. Tools that omit this are registered
   * but stay hidden/denied until a policy allows them.
   */
  readonly defaultAllow?: boolean;
}

export type HostedToolExecutor = (
  args: unknown,
  context: McpToolExecutionContext,
) => Promise<McpCallToolOutput>;

export interface HostedToolEntry extends HostedToolDescriptor {
  readonly execute: HostedToolExecutor;
}

export class HostedToolRegistry {
  private readonly tools = new Map<string, HostedToolEntry>();

  /** Register a read-only hosted capability with its executor. */
  register(descriptor: HostedToolDescriptor, execute: HostedToolExecutor): void {
    this.tools.set(descriptor.name, { ...descriptor, execute });
  }

  list(): HostedToolEntry[] {
    return [...this.tools.values()];
  }

  get(name: string): HostedToolEntry | undefined {
    return this.tools.get(name);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }
}

/** The default empty hosted registry; the composition root registers capabilities. */
export function createHostedToolRegistry(): HostedToolRegistry {
  return new HostedToolRegistry();
}
