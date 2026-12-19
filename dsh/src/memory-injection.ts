import { asRecord, textFromContent } from './content.js';
import type { AgentPreStepDecision, AgentPreStepPayload, Logger } from './dsh-types.js';

/**
 * Query-aware memory injection for the DeepSeek Harness host.
 *
 * The host assembles its dynamic runtime context before the `agent/pre-step`
 * waterfall and re-evaluates context text providers at request admission, after
 * the waterfall resolves. We therefore warm a per-session cache inside
 * `agent/pre-step` (an awaitable, root-visible waterfall) and expose the cached
 * block through a `ctx.systemPrompt.context()` contribution. The host owns the
 * durable user-role snapshot, framing, supersession, and compaction behavior;
 * this module only supplies best-effort project memory text.
 */

export const MEMORY_CONTEXT_NAME = 'provon:memory';
/** After the built-in working-directory/sandbox/CLI context slots (100–220). */
export const MEMORY_CONTEXT_ORDER = 300;
const MAX_CACHED_SESSIONS = 64;
const MAX_QUERY_CHARS = 200;

/** Stable session key shared by the pre-step payload and assembly context. */
export function preStepSessionId(payload: AgentPreStepPayload | unknown): string | undefined {
  const record = asRecord(payload);
  const agent = asRecord(record?.agent);
  const session = asRecord(agent?.session);
  const id = session?.id ?? agent?.id;
  return typeof id === 'string' && id.trim() ? id : undefined;
}

/**
 * Extract the latest genuine user prompt in the claimed batch. Synthetic
 * runtime-context notices are skipped so an injected snapshot never becomes
 * its own query.
 */
export function latestUserPrompt(messages: unknown): string {
  if (!Array.isArray(messages)) return '';
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = asRecord(messages[index]);
    if (!message || message.role !== 'user') continue;
    const source = asRecord(message.source);
    if (source?.kind === 'runtime-context') continue;
    const text = textFromContent(message.content).trim();
    if (text) return text.slice(0, MAX_QUERY_CHARS);
  }
  return '';
}

/**
 * Per-session memory text cache. A fetch is keyed by session and query so
 * concurrent steps for the same prompt share one request.
 */
export class MemoryContextCache {
  private readonly textBySession = new Map<string, string>();
  private readonly inflight = new Map<string, Promise<void>>();

  constructor(
    private readonly fetchContext: (query: string) => Promise<string | null>,
    private readonly logger?: Pick<Logger, 'debug' | 'warn'>,
  ) {}

  /** Text for the system-prompt context provider; empty contributes nothing. */
  textFor(sessionId: string | undefined): string {
    if (!sessionId) return '';
    return this.textBySession.get(sessionId) ?? '';
  }

  /** Fetch and cache the block for one turn; never rejects. */
  warm(sessionId: string | undefined, query: string): Promise<void> {
    const trimmedQuery = query.trim();
    if (!sessionId || !trimmedQuery) return Promise.resolve();
    const key = `${sessionId}\u0000${trimmedQuery}`;
    const existing = this.inflight.get(key);
    if (existing) return existing;

    const task = (async () => {
      try {
        const context = await this.fetchContext(trimmedQuery);
        if (context && context.trim()) this.setText(sessionId, context.trim());
      } catch (error) {
        this.logger?.debug?.(
          `provon memory context fetch failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, task);
    return task;
  }

  /**
   * `agent/pre-step` listener. The fetch runs alongside the host chain and is
   * awaited before the decision returns so request admission re-evaluates the
   * context provider with the fresh text.
   */
  async handlePreStep(
    payload: AgentPreStepPayload,
    next: () => Promise<AgentPreStepDecision>,
  ): Promise<AgentPreStepDecision> {
    const sessionId = preStepSessionId(payload);
    const query = latestUserPrompt(payload.messages);
    const warming = this.warm(sessionId, query);
    try {
      return await next();
    } finally {
      await warming;
    }
  }

  dispose(): void {
    this.textBySession.clear();
    this.inflight.clear();
  }

  private setText(sessionId: string, text: string): void {
    this.textBySession.set(sessionId, text);
    if (this.textBySession.size <= MAX_CACHED_SESSIONS) return;
    const oldest = this.textBySession.keys().next().value;
    if (oldest !== undefined) this.textBySession.delete(oldest);
  }
}
