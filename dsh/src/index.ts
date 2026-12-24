import type { Context } from './dsh-types.js';
import type { Config } from './config.js';
import { errorMessage } from './content.js';
import {
  MEMORY_CONTEXT_NAME,
  MEMORY_CONTEXT_ORDER,
  MEMORY_RECALL_CONTEXT_NAME,
  MEMORY_RECALL_CONTEXT_ORDER,
} from './memory-session-context.js';
import { ProvonRuntime } from './runtime.js';
import { registerStatusCommand } from './status.js';

export const name = 'provon';
export { Config } from './config.js';

/**
 * DeepSeek Harness bundle entry. The host calls `apply` once with the profile
 * row config; every registration below is an effect owned by this plugin.
 */
export function apply(ctx: Context, config: Config): void {
  try {
    const runtime = new ProvonRuntime(ctx, config);

    ctx.effect(() => () => runtime.dispose());

    if (runtime.config.guardEnabled) {
      ctx.on('tools/pre-execute', (exec, next) => runtime.guard.handle(exec, next));
    }
    // Memory commands resolve the workspace cwd from session events even when
    // both guard and trace are off, so memory injection alone keeps the
    // session/event subscription alive for cwd capture.
    if (
      runtime.config.guardEnabled ||
      runtime.config.traceEnabled ||
      runtime.config.memoryMode === 'inject'
    ) {
      ctx.on('session/event', (session, event) => {
        try {
          runtime.observeSessionEvent(session, event);
        } catch (error) {
          runtime.logger.warn(`Provon session projection failed: ${errorMessage(error)}`);
        }
      });
      ctx.on('session/disposed', (session) => {
        void runtime.disposeSession(session);
      });
    }
    ctx.on('llm-pi-ai/request-headers', (request, headers, next) =>
      runtime.annotateModelRequest(request, headers, next),
    );

    registerMemoryInjection(ctx, runtime);

    registerStatusCommand(ctx, runtime);

    try {
      ctx.get('settings')?.configure({ auto: true });
    } catch {
      /* The settings service is optional outside the web profile. */
    }

    runtime.kickOff();
  } catch (error) {
    try {
      ctx.logger?.warn(`Provon plugin failed to initialize: ${errorMessage(error)}`);
    } catch {
      /* A failing logger must not fail host boot. */
    }
  }
}

/**
 * Wire the two-layer memory delivery into the host's dynamic context. The
 * `agent/pre-step` waterfall freezes the stable baseline before request
 * admission re-evaluates the `systemPrompt.context()` providers, and computes
 * the query-ranked recall block for the current turn. The baseline is registered
 * before recall so the stable prefix stays cacheable; the dynamic recall block
 * follows it.
 *
 * Profile plugins mount concurrently, so the `systemPrompt` service can become
 * active after this plugin applies. A Cordis injected child fiber keeps this
 * wiring dormant until the service is ready, tears it down if the provider
 * unloads, and never loads on hosts without the service, leaving guard/trace
 * unaffected.
 */
function registerMemoryInjection(ctx: Context, runtime: ProvonRuntime): void {
  if (runtime.config.memoryMode !== 'inject') return;

  ctx.inject(['systemPrompt'], (scope) => {
    const systemPrompt = scope.get('systemPrompt');
    if (!systemPrompt) return;

    scope.effect(() =>
      systemPrompt.context({
        name: MEMORY_CONTEXT_NAME,
        order: MEMORY_CONTEXT_ORDER,
        interpolate: false,
        text: (assembly) => runtime.memoryContext.baselineTextFor(assembly?.session?.id),
      }),
    );
    scope.effect(() =>
      systemPrompt.context({
        name: MEMORY_RECALL_CONTEXT_NAME,
        order: MEMORY_RECALL_CONTEXT_ORDER,
        interpolate: false,
        text: (assembly) => runtime.memoryContext.recallTextFor(assembly?.session?.id),
      }),
    );

    scope.on('agent/pre-step', (payload, next) =>
      runtime.memoryContext.handlePreStep(payload, next),
    );
  });
}
