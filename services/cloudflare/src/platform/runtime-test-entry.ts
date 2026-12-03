import type { WorkerRuntimeTestEnv } from './runtime-test-env.js';
export { GatewayUsageStateDurableObject } from '../gateway/state/usage-state.js';
export { DiagnosticsCoordinatorDurableObject } from '../diagnostics/coordinator.js';
export { McpRuntimeStateDurableObject } from '../mcp/state/runtime-state-do.js';

export default {
  fetch(): Response {
    return Response.json({ ok: true });
  },
  async queue(batch, env): Promise<void> {
    for (const message of batch.messages) {
      await env.PROVON_GATEWAY_CACHE.put(
        'queue:last',
        JSON.stringify({ id: message.id, body: message.body, attempts: message.attempts }),
      );
      message.ack();
    }
  },
} satisfies ExportedHandler<WorkerRuntimeTestEnv>;
