import type { AttributeValue, OTelSpan } from '@provon/telemetry-schema';
import type { Session, SessionEvent } from './dsh-types.js';
import type { GuardDecisionRecord } from './guard-record.js';
import { ConversationWindow, type ConversationDelta } from './conversation-window.js';
import { stringField } from './content.js';
import { SessionTrace, type SubagentCatalogEntry } from './session-trace.js';

export interface TraceManagerOptions {
  content: 'full' | 'summary';
  resourceAttributes(): Record<string, AttributeValue>;
  sink(spans: readonly OTelSpan[]): void;
  onTrace(sessionId: string, traceId: string): void;
  onError?(error: unknown): void;
}

interface AgentIdentity {
  id: string;
  name: string;
}

const DEFAULT_AGENT: AgentIdentity = { id: 'deepseek-harness', name: 'DeepSeek Harness' };
const SUBAGENT_FALLBACK: AgentIdentity = {
  id: 'deepseek-harness-subagent',
  name: 'DeepSeek Harness Subagent',
};

/** Owns one event projection per live session and drops it on disposal. */
export class TraceManager {
  private readonly sessions = new Map<string, SessionTrace>();
  private readonly conversationBySession = new Map<string, string>();
  private readonly cwdBySession = new Map<string, string>();
  private readonly agentBySession = new Map<string, AgentIdentity>();
  private readonly subagentSessions = new Set<string>();
  private readonly conversation = new ConversationWindow();

  constructor(private readonly options: TraceManagerOptions) {}

  handle(session: Session, event: SessionEvent): void {
    this.captureCwd(session, event);
    this.conversation.handle(session, event);
    this.traceFor(session).handle(event);
  }

  /**
   * Feeds the review window without projecting spans. Guards need conversation
   * evidence even when trace capture is disabled. Workspace cwd is session
   * metadata, not trace content, so it is captured on this path too: the
   * `/provon remember` command resolves MEMORY.md from it regardless of the
   * traceEnabled setting.
   */
  observe(session: Session, event: SessionEvent): void {
    this.captureCwd(session, event);
    this.conversation.handle(session, event);
  }

  /** Remember a cwd supplied directly by a pre-step payload (no event needed). */
  rememberCwd(sessionId: string | undefined, cwd: string | undefined): void {
    const trimmed = cwd?.trim();
    if (sessionId && trimmed) this.cwdBySession.set(sessionId, trimmed);
  }

  private captureCwd(session: Session, event: SessionEvent): void {
    if (session.header?.cwd && !this.cwdBySession.has(session.id)) {
      this.cwdBySession.set(session.id, session.header.cwd);
    }
    if (event.type === 'working-directory/change') {
      const cwd = stringField(event.data, 'cwd');
      if (cwd) this.cwdBySession.set(session.id, cwd);
    }
  }

  conversationDelta(sessionId: string | undefined): ConversationDelta | null {
    return sessionId ? this.conversation.deltaFor(sessionId) : null;
  }

  acknowledgeConversation(
    sessionId: string | undefined,
    delta: ConversationDelta,
    cursor: string | null,
  ): void {
    if (sessionId) this.conversation.acknowledge(sessionId, delta, cursor);
  }

  async dispose(session: Session): Promise<void> {
    this.conversation.clear(session.id);
    const trace = this.sessions.get(session.id);
    if (!trace) {
      this.cwdBySession.delete(session.id);
      this.conversationBySession.delete(session.id);
      this.agentBySession.delete(session.id);
      this.subagentSessions.delete(session.id);
      return;
    }
    this.sessions.delete(session.id);
    await trace.dispose(Date.now());
    this.conversationBySession.delete(session.id);
    this.cwdBySession.delete(session.id);
    this.agentBySession.delete(session.id);
    this.subagentSessions.delete(session.id);
  }

  async disposeAll(): Promise<void> {
    const traces = [...this.sessions.values()];
    this.sessions.clear();
    this.conversation.clearAll();
    await Promise.all(traces.map((trace) => trace.dispose(Date.now())));
    this.conversationBySession.clear();
    this.cwdBySession.clear();
    this.agentBySession.clear();
    this.subagentSessions.clear();
  }

  /** Attach a guard decision to the session's active turn. */
  recordGuard(
    sessionId: string,
    callId: string,
    toolName: string,
    task: Promise<GuardDecisionRecord>,
  ): boolean {
    return this.sessions.get(sessionId)?.recordGuard(callId, toolName, task) ?? false;
  }

  /** A gateway model call records usage on the Gateway trace. */
  noteGatewayModelCall(sessionId: string): void {
    this.sessions.get(sessionId)?.noteGatewayModelCall();
  }

  /** The active turn's trace boundary, when the session has an open turn. */
  activeTurnTrace(sessionId: string | undefined): { traceId: string; parentSpanId: string } | null {
    if (!sessionId) return null;
    return this.sessions.get(sessionId)?.activeTurnTrace() ?? null;
  }

  conversationFor(sessionId: string | undefined): string | undefined {
    if (!sessionId) return undefined;
    return this.conversationBySession.get(sessionId) ?? sessionId;
  }

  agentFor(sessionId: string | undefined): AgentIdentity {
    if (!sessionId) return DEFAULT_AGENT;
    const known = this.agentBySession.get(sessionId);
    if (known) return known;
    return this.subagentSessions.has(sessionId) ? SUBAGENT_FALLBACK : DEFAULT_AGENT;
  }

  cwdFor(sessionId: string | undefined): string | undefined {
    return sessionId ? this.cwdBySession.get(sessionId) : undefined;
  }

  private traceFor(session: Session): SessionTrace {
    const existing = this.sessions.get(session.id);
    if (existing) return existing;

    const conversationId = this.conversationIdFor(session);
    this.conversationBySession.set(session.id, conversationId);
    const isSubagent = session.header?.origin === 'subagent';
    if (isSubagent) this.subagentSessions.add(session.id);

    const created = new SessionTrace({
      sessionId: session.id,
      conversationId,
      content: this.options.content,
      resourceAttributes: this.options.resourceAttributes,
      sink: this.options.sink,
      onTrace: (traceId) => this.options.onTrace(session.id, traceId),
      onError: this.options.onError,
      agent: () => this.agentFor(session.id),
      cwd: () => this.cwdBySession.get(session.id) ?? session.header?.cwd,
      completionContract: !isSubagent,
      onSubagentCatalog: (child) => this.registerSubagent(session.id, child),
    });
    this.sessions.set(session.id, created);
    return created;
  }

  private conversationIdFor(session: Session): string {
    const parent = session.header?.origin === 'subagent' ? session.header.parentSession : undefined;
    if (!parent) return session.id;
    // Reuse the root conversation so every participant stays in one run.
    return this.conversationBySession.get(parent) ?? parent;
  }

  private registerSubagent(parentSessionId: string, child: SubagentCatalogEntry): void {
    const conversationId = this.conversationBySession.get(parentSessionId) ?? parentSessionId;
    this.conversationBySession.set(child.id, conversationId);
    this.subagentSessions.add(child.id);
    const name = child.name?.trim();
    const label = child.label?.trim();
    this.agentBySession.set(child.id, {
      id: name || SUBAGENT_FALLBACK.id,
      name: label || name || SUBAGENT_FALLBACK.name,
    });
  }
}
