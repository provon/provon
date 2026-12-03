import { DurableObject } from 'cloudflare:workers';
import type { McpEnv } from '../../env.js';
import { json } from '../../platform/durable-object-actor.js';
import {
  McpRuntimeStateStorage,
  type McpRuntimeStateOp,
} from '../../platform/mcp/runtime-state.js';

/**
 * Project-keyed Durable Object backing the MCP Worker tool gateway.
 *
 * One instance per project owns that project's per-principal adjacency snapshots
 * and fixed-window rate buckets. The DO serializes all requests for a given
 * project key, so the read-compare-write inside {@link McpRuntimeStateStorage}
 * is atomic per key — replacing any process-local Map, which would be shed
 * between Worker invocations and shared across no project boundary.
 */
export class McpRuntimeStateDurableObject extends DurableObject<McpEnv> {
  private readonly state: McpRuntimeStateStorage;

  constructor(ctx: DurableObjectState, env: McpEnv) {
    super(ctx, env);
    this.state = new McpRuntimeStateStorage(ctx.storage);
  }

  override async fetch(request: Request): Promise<Response> {
    try {
      const op = (await request.json()) as McpRuntimeStateOp;
      return json(await this.state.handle(op));
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  }
}
