import {
  MEMORY_RECALL_DEFAULT_LIMIT,
  MEMORY_RECALL_MAX_CHARS,
  planMemoryInjection,
  renderMemoryInjection,
  selectRecallMemories,
  type MemoryDocumentEntry,
} from '@provon/memory';
import { asRecord } from './content.js';
import type { AgentPreStepDecision, AgentPreStepPayload, Logger } from './dsh-types.js';

/**
 * Two-layer memory delivery for the DeepSeek Harness host.
 *
 * The MEMORY.md / synced store is the full local memory set. Each session has
 * two physically distinct injections:
 *
 * - **baseline** (`provon:memory`, order 300): the stable curated core, frozen
 *   once on the first `agent/pre-step`. It sits in the stable system-prompt
 *   prefix so prefix caching stays effective and the turn is deterministic.
 * - **recall** (`provon:memory-recall`, order 301): a lean per-turn block
 *   ranked against the latest user message over the *full* entry set, excluding
 *   fingerprints already in the baseline. It is appended after the baseline so
 *   its per-turn variation only invalidates the suffix.
 *
 * Both layers render through the shared `@provon/memory` contract. The host
 * re-evaluates `systemPrompt.context()` providers at request admission after
 * the pre-step waterfall resolves, so the warmed/frozen text is present on the
 * first turn and every later turn.
 */

export const MEMORY_CONTEXT_NAME = 'provon:memory';
export const MEMORY_RECALL_CONTEXT_NAME = 'provon:memory-recall';
/** After the built-in working-directory/sandbox/CLI context slots (100–220). */
export const MEMORY_CONTEXT_ORDER = 300;
/** Immediately after the stable baseline so the dynamic suffix starts late. */
export const MEMORY_RECALL_CONTEXT_ORDER = 301;

/** Keep ranking input bounded; a very long prompt is still one query. */
const PRE_STEP_QUERY_MAX_CHARS = 500;

/** Stable session key shared by the pre-step payload and assembly context. */
export function preStepSessionId(payload: AgentPreStepPayload | unknown): string | undefined {
  const record = asRecord(payload);
  const agent = asRecord(record?.agent);
  const session = asRecord(agent?.session);
  const id = session?.id ?? agent?.id;
  return typeof id === 'string' && id.trim() ? id : undefined;
}

/** Best-effort workspace cwd carried directly by the pre-step payload. */
export function preStepCwd(payload: AgentPreStepPayload | unknown): string | undefined {
  const record = asRecord(payload);
  const direct = typeof record?.['cwd'] === 'string' ? (record['cwd'] as string) : undefined;
  if (direct?.trim()) return direct;
  const agent = asRecord(record?.agent);
  const session = asRecord(agent?.session);
  const header = asRecord(session?.header);
  const cwd = header?.['cwd'];
  return typeof cwd === 'string' && cwd.trim() ? cwd : undefined;
}

/**
 * Extract the latest user prompt from a pre-step message list. Tool/assistant
 * messages are not queries; content may be a plain string or an OpenAI-style
 * part array. Returns undefined when no user text is present.
 */
export function extractPreStepQuery(payload: AgentPreStepPayload | unknown): string | undefined {
  const record = asRecord(payload);
  const messages = Array.isArray(record?.messages) ? record!.messages : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = asRecord(messages[index]);
    if (!message) continue;
    const role = typeof message.role === 'string' ? message.role.toLowerCase() : '';
    // An explicit non-user role (tool/assistant/system) is never a query; a
    // missing role is treated as user-like for defensive host compatibility.
    if (role && role !== 'user' && role !== 'human') continue;
    const text = messageContentText(message.content);
    if (text && text.trim()) return text.trim().slice(0, PRE_STEP_QUERY_MAX_CHARS);
  }
  return undefined;
}

function messageContentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        const record = asRecord(part);
        if (!record) return '';
        if (typeof record.text === 'string') return record.text as string;
        if (typeof record.content === 'string') return record.content as string;
        if (Array.isArray(record.content)) return messageContentText(record.content);
        return '';
      })
      .join('\n');
  }
  const record = asRecord(content);
  if (record && typeof record.text === 'string') return record.text;
  return '';
}

export type SessionMemoryEntriesLoader = (
  sessionId: string,
  cwdHint?: string,
) => Promise<readonly MemoryDocumentEntry[]>;

/**
 * Per-session two-layer memory state. Baseline loads/freezes once; recall is
 * recomputed synchronously on each pre-step from the cached full entry set.
 * Every method is best-effort: a missing/unreadable document contributes no
 * context and never blocks a turn.
 */
export class SessionMemoryContext {
  private readonly entriesBySession = new Map<string, readonly MemoryDocumentEntry[]>();
  private readonly baselineBySession = new Map<string, string>();
  private readonly baselineFingerprintsBySession = new Map<string, ReadonlySet<string>>();
  private readonly recallBySession = new Map<string, string>();
  private readonly warming = new Map<string, Promise<void>>();

  constructor(
    private readonly loadEntries: SessionMemoryEntriesLoader,
    private readonly logger?: Pick<Logger, 'debug' | 'warn'>,
  ) {}

  /** Frozen baseline text for the stable system-prompt context provider. */
  baselineTextFor(sessionId: string | undefined): string {
    if (!sessionId) return '';
    return this.baselineBySession.get(sessionId) ?? '';
  }

  /** Latest per-turn recall text for the dynamic context provider. */
  recallTextFor(sessionId: string | undefined): string {
    if (!sessionId) return '';
    return this.recallBySession.get(sessionId) ?? '';
  }

  /**
   * Load the full entry set and freeze the baseline once. Never rejects: a
   * missing or unreadable MEMORY.md simply contributes no context and is not
   * retried on every step; the next session gets a fresh load.
   */
  warm(sessionId: string | undefined, cwdHint?: string): Promise<void> {
    if (!sessionId) return Promise.resolve();
    if (this.baselineBySession.has(sessionId)) return Promise.resolve();
    const existing = this.warming.get(sessionId);
    if (existing) return existing;

    const task = (async () => {
      try {
        const entries = await this.loadEntries(sessionId, cwdHint);
        const list = [...entries];
        this.entriesBySession.set(sessionId, list);
        const plan = planMemoryInjection(list);
        this.baselineBySession.set(sessionId, plan.text ?? '');
        this.baselineFingerprintsBySession.set(
          sessionId,
          new Set(
            plan.included
              .map((entry) => entry.fingerprint)
              .filter((fingerprint): fingerprint is string => Boolean(fingerprint)),
          ),
        );
      } catch (error) {
        this.logger?.debug?.(
          `provon memory session load failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        this.entriesBySession.set(sessionId, []);
        this.baselineBySession.set(sessionId, '');
        this.baselineFingerprintsBySession.set(sessionId, new Set());
      } finally {
        this.warming.delete(sessionId);
      }
    })();
    this.warming.set(sessionId, task);
    return task;
  }

  /**
   * Recompute the query-driven recall block for one pre-step. Pure and synchronous
   * once the baseline load settled; an empty query or no match clears the block.
   */
  updateRecall(sessionId: string | undefined, payload: AgentPreStepPayload | unknown): void {
    if (!sessionId) return;
    const entries = this.entriesBySession.get(sessionId);
    if (!entries) return;
    const query = extractPreStepQuery(payload);
    if (!query) {
      this.recallBySession.set(sessionId, '');
      return;
    }
    const selected = selectRecallMemories(entries, query, {
      limit: MEMORY_RECALL_DEFAULT_LIMIT,
      excludeFingerprints: this.baselineFingerprintsBySession.get(sessionId),
    });
    this.recallBySession.set(
      sessionId,
      renderMemoryInjection(selected, { maxChars: MEMORY_RECALL_MAX_CHARS }) ?? '',
    );
  }

  /** `agent/pre-step` listener; baseline + recall are ready before the decision returns. */
  async handlePreStep(
    payload: AgentPreStepPayload,
    next: () => Promise<AgentPreStepDecision>,
  ): Promise<AgentPreStepDecision> {
    const sessionId = preStepSessionId(payload);
    const warming = this.warm(sessionId, preStepCwd(payload));
    try {
      return await next();
    } finally {
      await warming;
      this.updateRecall(sessionId, payload);
    }
  }

  /** Drop one session's state (session disposal). */
  forgetSession(sessionId: string | undefined): void {
    if (!sessionId) return;
    this.entriesBySession.delete(sessionId);
    this.baselineBySession.delete(sessionId);
    this.baselineFingerprintsBySession.delete(sessionId);
    this.recallBySession.delete(sessionId);
    this.warming.delete(sessionId);
  }

  dispose(): void {
    this.entriesBySession.clear();
    this.baselineBySession.clear();
    this.baselineFingerprintsBySession.clear();
    this.recallBySession.clear();
    this.warming.clear();
  }
}
