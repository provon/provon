/**
 * Binding contract for the synthetic test runtime Worker declared in
 * `wrangler.test.jsonc`. It belongs to the worker entry beside it
 * (`runtime-test-entry.ts`), not to any deployable production Worker, so it
 * stays out of the production binding contract in `src/env.ts`.
 */
import type { DiagnosticsCoordinatorDurableObject } from '../diagnostics/coordinator.js';
import type { GatewayUsageStateDurableObject } from '../gateway/state/usage-state.js';
import type { McpRuntimeStateDurableObject } from '../mcp/state/runtime-state-do.js';

export interface WorkerRuntimeTestEnv {
  PROVON_GATEWAY_CACHE: KVNamespace;
  PROVON_BLOB_BUCKET: R2Bucket;
  PROVON_META_DB: D1Database;
  PROVON_METERING_DB: D1Database;
  PROVON_DIAGNOSTICS_COORDINATOR: DurableObjectNamespace<DiagnosticsCoordinatorDurableObject>;
  PROVON_DIAGNOSTICS_QUEUE: Queue;
  PROVON_TEST_QUEUE: Queue;
  PROVON_GATEWAY_USAGE_STATE: DurableObjectNamespace<GatewayUsageStateDurableObject>;
  PROVON_MCP_RUNTIME_STATE: DurableObjectNamespace<McpRuntimeStateDurableObject>;
}
