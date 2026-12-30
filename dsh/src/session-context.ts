import { asRecord } from './content.js';
import type { AgentPreStepDecision, AgentPreStepPayload, Logger } from './dsh-types.js';

/**
 * Per-session delivery cache for server-rendered project context (memories and
 * check rules). On the first `agent/pre-step` of a session the plugin fetches
 * each context block once and freezes it for the session so it sits in the
 * stable system-prompt prefix and preserves prefix caching. Failures are
 * best-effort: a missing context contributes nothing and never blocks a turn.
 */

export const MEMORY_CONTEXT_NAME = 'provon:memory';
/** After the built-in working-directory/sandbox/CLI context slots (100–220). */
export const MEMORY_CONTEXT_ORDER = 300;

export const CHECKS_CONTEXT_NAME = 'provon:checks';
export const CHECKS_CONTEXT_ORDER = 310;

/** Stable session key shared by the pre-step payload and assembly context. */
export function preStepSessionId(payload: AgentPreStepPayload | unknown): string | undefined {
  const record = asRecord(payload);
  const agent = asRecord(record?.agent);
  const session = asRecord(agent?.session);
  const id = session?.id ?? agent?.id;
  return typeof id === 'string' && id.trim() ? id : undefined;
}

export type SessionContextLoader = (sessionId: string) => Promise<string | null>;

/**
 * Per-session frozen context block. The loader runs once per session; every
 * method is best-effort and a load failure yields an empty block.
 */
export class SessionContextCache {
  private readonly textBySession = new Map<string, string>();
  private readonly warming = new Map<string, Promise<void>>();

  constructor(
    private readonly load: SessionContextLoader,
    private readonly logger?: Pick<Logger, 'debug' | 'warn'>,
  ) {}

  /** Frozen context block for the session's system-prompt provider. */
  textFor(sessionId: string | undefined): string {
    if (!sessionId) return '';
    return this.textBySession.get(sessionId) ?? '';
  }

  /**
   * Load and freeze one session's context once. Never rejects: an unavailable
   * API or empty context contributes no text and is not retried on every step;
   * the next session gets a fresh load.
   */
  warm(sessionId: string | undefined): Promise<void> {
    if (!sessionId) return Promise.resolve();
    if (this.textBySession.has(sessionId)) return Promise.resolve();
    const existing = this.warming.get(sessionId);
    if (existing) return existing;

    const task = (async () => {
      try {
        const text = await this.load(sessionId);
        this.textBySession.set(sessionId, typeof text === 'string' ? text : '');
      } catch (error) {
        this.logger?.debug?.(
          `provon session context load failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        this.textBySession.set(sessionId, '');
      } finally {
        this.warming.delete(sessionId);
      }
    })();
    this.warming.set(sessionId, task);
    return task;
  }

  /** `agent/pre-step` listener; the frozen context is ready before the decision returns. */
  async handlePreStep(
    payload: AgentPreStepPayload,
    next: () => Promise<AgentPreStepDecision>,
  ): Promise<AgentPreStepDecision> {
    const sessionId = preStepSessionId(payload);
    const warming = this.warm(sessionId);
    try {
      return await next();
    } finally {
      await warming;
    }
  }

  /** Drop one session's state (session disposal). */
  forgetSession(sessionId: string | undefined): void {
    if (!sessionId) return;
    this.textBySession.delete(sessionId);
    this.warming.delete(sessionId);
  }

  dispose(): void {
    this.textBySession.clear();
    this.warming.clear();
  }
}
