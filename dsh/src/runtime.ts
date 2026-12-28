import type { AttributeValue, OTelSpan } from '@provon/telemetry-schema';
import type { MemoryKind, MemoryRecord } from '@provon/memory';
import type {
  Context,
  Logger,
  PiAiRequestHeaderContext,
  Session,
  SessionEvent,
  ToolExecution,
} from './dsh-types.js';
import { resolveConfig, type Config, type ResolvedConfig } from './config.js';
import { ProvonClient, isAuthorizationError } from './client.js';
import type { ConversationDelta } from './conversation-window.js';
import { asRecord, errorMessage, stringField } from './content.js';
import { sessionLink } from './endpoints.js';
import { SpanExporter } from './exporter.js';
import { ToolGuard, buildGuardFallbackSpan, type LastGuardDecision } from './guard.js';
import type { GuardDecisionRecord } from './guard-record.js';
import { SessionMemoryContext } from './memory-session-context.js';
import { SpanSpool } from './spool.js';
import { TraceManager } from './trace-manager.js';
import {
  PendingAskQuestions,
  buildCapturedQuestionBody,
  callIdFromToolResultEvent,
  isAskUserQuestionTool,
  isFailedToolResult,
} from './questions.js';

export interface RuntimeState {
  ready: boolean;
  invalidKey: boolean;
  projectId?: string;
  projectSlug?: string;
  projectName?: string;
  lastProbeError?: string;
}

/** Composition root for the host-side plugin: config, transport, trace, and guard. */
export class ProvonRuntime {
  readonly config: ResolvedConfig;
  readonly logger: Logger;
  readonly client: ProvonClient | null;
  readonly spool: SpanSpool | null;
  readonly exporter: SpanExporter | null;
  readonly guard: ToolGuard;
  readonly trace: TraceManager;
  readonly memoryContext: SessionMemoryContext;
  readonly state: RuntimeState = { ready: false, invalidKey: false };

  private timer: ReturnType<typeof setInterval> | undefined;
  private lastDecision: LastGuardDecision | undefined;
  private readonly lastTraceBySession = new Map<string, string>();
  private latestTraceId: string | undefined;
  private latestConversationId: string | undefined;
  private readonly pendingAskQuestions = new PendingAskQuestions();
  private readyPromise: Promise<void> | undefined;

  constructor(ctx: Context, config: Config) {
    this.config = resolveConfig(config);
    this.logger = createLogger(ctx);
    this.client = this.config.apiKey
      ? new ProvonClient({
          apiOrigin: this.config.apiOrigin,
          otelOrigin: this.config.otelOrigin,
          apiKey: this.config.apiKey,
          projectId: this.config.projectId,
          guardTimeoutMs: this.config.guardTimeoutMs,
        })
      : null;
    this.spool = this.client ? new SpanSpool(this.config.spoolDir, this.logger) : null;
    this.exporter =
      this.client && this.spool
        ? new SpanExporter(
            (spans) => this.client!.exportSpans(spans),
            this.spool,
            this.logger,
            (error) => {
              if (isAuthorizationError(error)) this.markInvalidKey();
            },
          )
        : null;
    this.trace = new TraceManager({
      content: this.config.traceContent,
      resourceAttributes: () => this.resourceAttributes(),
      sink: (spans) => this.exportSpans(spans),
      onTrace: (sessionId, traceId) => {
        this.recordTrace(sessionId, traceId);
        void this.exporter?.flush();
      },
      onError: (error) =>
        this.logger.warn(`Provon session projection failed: ${errorMessage(error)}`),
    });
    this.guard = new ToolGuard(this);
    this.memoryContext = new SessionMemoryContext(async () => {
      await this.waitForProjectReady();
      if (!this.client) return null;
      try {
        return await this.client.getMemoryContext();
      } catch (error) {
        this.logger.debug?.(`provon memory context fetch failed: ${errorMessage(error)}`);
        return null;
      }
    }, this.logger);
  }

  /** Start background discovery and keep its promise for first-turn sync. */
  kickOff(): void {
    this.readyPromise = this.start().catch(() => undefined);
  }

  private async waitForProjectReady(timeoutMs = 2_500): Promise<void> {
    if (!this.readyPromise) return;
    await Promise.race([
      this.readyPromise,
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }

  /** Explicit-write entry point for `/provon remember`. */
  async rememberMemory(input: { kind: MemoryKind; content: string }): Promise<MemoryRecord> {
    if (!this.client) {
      throw new Error(
        'Adding a memory needs a connected Provon project key (set apiKey/apiKeyEnv).',
      );
    }
    return this.client.createMemory(input);
  }

  /** Active project memories for `/provon memories` and numbered forget. */
  async listMemories(): Promise<MemoryRecord[]> {
    if (!this.client) {
      throw new Error(
        'Listing memories needs a connected Provon project key (set apiKey/apiKeyEnv).',
      );
    }
    return this.client.listMemories();
  }

  /** Delete one shared project memory (removed for the whole team). */
  async forgetMemory(memoryId: string): Promise<void> {
    if (!this.client) {
      throw new Error(
        'Deleting a memory needs a connected Provon project key (set apiKey/apiKeyEnv).',
      );
    }
    await this.client.deleteMemory(memoryId);
  }

  get canSend(): boolean {
    return this.client !== null && !this.state.invalidKey;
  }

  async start(): Promise<void> {
    if (!this.client || !this.exporter) {
      this.logger.info(
        'Provon is not connected: set apiOrigin and apiKey in Settings → Plugins → Provon.',
      );
      return;
    }

    try {
      const probe = await this.client.probe();
      this.state.ready = true;
      this.state.projectId = probe.projectId ?? this.config.projectId;
      this.state.projectSlug = probe.projectSlug;
      this.state.projectName = probe.projectName;
      this.client.updateProjectId(this.state.projectId);
      this.logger.info(
        `Provon connected${probe.projectName ? ` (${probe.projectName})` : ''}; ${this.config.mode === 'protect' ? 'protecting' : 'observing'}.`,
      );
      this.startFlushTimer();
      await this.exporter.drainSpool();
    } catch (error) {
      if (error instanceof Error && 'status' in error && error.status === 401) {
        this.markInvalidKey();
        return;
      }
      if (error instanceof Error && 'status' in error && error.status === 403) {
        // The key is valid but lacks workspace:read; trace and guard can still work.
        this.state.ready = true;
        this.state.lastProbeError = 'Project discovery skipped: key lacks workspace:read.';
        this.startFlushTimer();
        await this.exporter.drainSpool();
        return;
      }
      // A transient probe failure must not disable local evidence capture.
      this.state.ready = true;
      this.state.lastProbeError = errorMessage(error);
      this.logger.warn(`Provon connection probe failed: ${errorMessage(error)}`);
      this.startFlushTimer();
      await this.exporter.drainSpool();
    }
  }

  exportSpans(spans: readonly OTelSpan[]): void {
    if (!this.canSend) return;
    this.exporter?.push(spans);
  }

  recordLastDecision(decision: LastGuardDecision): void {
    this.lastDecision = decision;
  }

  sessionCwd(sessionId?: string): string | undefined {
    return this.trace.cwdFor(sessionId);
  }

  conversationIdFor(sessionId?: string): string | undefined {
    // Same derivation as the OTLP `gen_ai.conversation.id` attribute.
    return this.trace.conversationFor(sessionId);
  }

  deltaFor(sessionId?: string): ConversationDelta | null {
    return this.trace.conversationDelta(sessionId);
  }

  acknowledgeDelta(
    sessionId: string | undefined,
    delta: ConversationDelta,
    cursor: string | null,
  ): void {
    this.trace.acknowledgeConversation(sessionId, delta, cursor);
  }

  guardTrace(sessionId?: string): { traceId: string; parentSpanId: string } | null {
    return this.trace.activeTurnTrace(sessionId);
  }

  /**
   * Feeds one session event into the review window and, when tracing is on,
   * into the trace projector. Guarding must keep working with tracing disabled.
   */
  observeSessionEvent(session: Session, event: SessionEvent): void {
    if (this.config.traceEnabled) this.trace.handle(session, event);
    else this.trace.observe(session, event);
    this.observeAskToolEvent(session, event);
  }

  /** Drop the pending ask record once Provon answered the tool call itself. */
  forgetPendingQuestion(sessionId: string | undefined, callId: string): void {
    if (sessionId) this.pendingAskQuestions.forget(sessionId, callId);
  }

  /**
   * Track ask-user tool calls and capture the person's answer from the matching
   * `tool/result` event back into the project question ledger.
   */
  private observeAskToolEvent(session: Session, event: SessionEvent): void {
    if (event.type === 'tool/call') {
      const name = stringField(event.data, 'name');
      const callId = stringField(event.data, 'callId');
      if (!name || !callId || !isAskUserQuestionTool(name)) return;
      const cwd = this.sessionCwd(session.id);
      this.pendingAskQuestions.remember({
        sessionId: session.id,
        callId,
        toolName: name,
        toolArguments: asRecord(event.data)?.arguments ?? {},
        ...(cwd ? { cwd } : {}),
      });
      return;
    }
    if (event.type !== 'tool/result') return;
    const callId = callIdFromToolResultEvent(event.data);
    if (!callId) return;
    if (isFailedToolResult(event.data)) {
      this.pendingAskQuestions.forget(session.id, callId);
      return;
    }
    const pending = this.pendingAskQuestions.take(session.id, callId);
    if (!pending || !this.client) return;
    const body = buildCapturedQuestionBody({
      sessionId: session.id,
      callId,
      toolInput: pending.toolArguments,
      response: event.data,
      ...(pending.cwd ? { cwd: pending.cwd } : {}),
    });
    if (!body) return;
    void this.client
      .captureQuestionAnswer(body)
      .then((ok) => {
        if (!ok) this.logger.debug?.('Provon question capture was rejected.');
      })
      .catch((error) => {
        this.logger.debug?.(`Provon question capture failed: ${errorMessage(error)}`);
      });
  }

  /** Attach the decision to the turn trace; fall back to a standalone span only when none exists. */
  recordGuard(exec: ToolExecution, task: Promise<GuardDecisionRecord>): void {
    const sessionId = exec.agent?.id;
    if (sessionId && this.trace.recordGuard(sessionId, exec.callId, exec.name, task)) return;

    void Promise.resolve(task)
      .then((record) => {
        this.exportSpans([
          buildGuardFallbackSpan({
            exec,
            record,
            resourceAttributes: this.resourceAttributes(),
            agent: this.trace.agentFor(sessionId),
            conversationId: this.trace.conversationFor(sessionId),
          }),
        ]);
      })
      .catch((error) => {
        this.logger.warn(`Provon guard evidence failed: ${errorMessage(error)}`);
      });
  }

  /**
   * Correlate model calls with the dsh session. Only requests that target the
   * Provon Gateway receive the headers, so provider calls never leak a session
   * identifier. Ordinary conversation requests are stamped; auxiliary calls
   * (title generation, search) are left alone.
   */
  annotateModelRequest(
    request: PiAiRequestHeaderContext,
    headers: Headers,
    next: () => Headers,
  ): Headers {
    const prepared = next();
    if (!request.sessionId || request.purpose !== undefined) return prepared;
    if (!isGatewayBaseUrl(request.baseURL)) return prepared;

    const conversationId = this.trace.conversationFor(request.sessionId);
    if (conversationId) prepared.set('x-otel-gen-ai-conversation-id', conversationId);
    const agent = this.trace.agentFor(request.sessionId);
    const agentId = asciiHeader(agent.id);
    if (agentId) prepared.set('x-otel-gen-ai-agent-id', agentId);
    const agentName = asciiHeader(agent.name);
    if (agentName) prepared.set('x-otel-gen-ai-agent-name', agentName);
    // The Gateway trace owns this model call's usage; do not count it twice.
    this.trace.noteGatewayModelCall(request.sessionId);
    return prepared;
  }

  markInvalidKey(): void {
    if (this.state.invalidKey) return;
    this.state.invalidKey = true;
    this.state.lastProbeError = 'Provon rejected the project API key.';
    this.logger.warn(
      'Provon rejected the project API key. Set a default project key in Settings → Plugins → Provon.',
    );
  }

  resourceAttributes(): Record<string, AttributeValue> {
    const projectId = this.state.projectId ?? this.config.projectId;
    return {
      'service.name': 'deepseek-harness',
      'provon.integration': 'dsh-plugin',
      ...(projectId ? { 'provon.project_id': projectId } : {}),
    };
  }

  sessionLinkFor(sessionId?: string): string | undefined {
    const hasRecordedTrace = sessionId
      ? this.lastTraceBySession.has(sessionId)
      : this.latestTraceId !== undefined;
    if (!hasRecordedTrace) return undefined;
    const conversationId = sessionId
      ? (this.conversationIdFor(sessionId) ?? sessionId)
      : this.latestConversationId;
    if (!conversationId) return undefined;
    const project = this.state.projectSlug ?? this.state.projectId ?? this.config.projectId;
    if (!project) return undefined;
    return sessionLink(this.config.workbenchUrl, project, conversationId);
  }

  statusText(sessionId?: string): string {
    const lines: string[] = [];
    if (!this.client) {
      lines.push('Provon · not connected');
      lines.push('Set apiOrigin and apiKey in Settings → Plugins → Provon.');
      return lines.join('\n');
    }
    if (this.state.invalidKey) {
      lines.push('Provon · disconnected (invalid API key)');
      lines.push('Set a default project key in Settings → Plugins → Provon.');
      return lines.join('\n');
    }

    lines.push(`Provon · ${this.config.mode === 'protect' ? 'protecting' : 'observing'}`);
    lines.push(`Endpoint: ${this.config.apiOrigin}`);
    if (this.state.projectName || this.state.projectId) {
      const id = this.state.projectId ? ` (${this.state.projectId})` : '';
      lines.push(`Project: ${this.state.projectName ?? 'connected'}${id}`);
    }
    lines.push(
      `Trace: ${this.config.traceEnabled ? `on (${this.config.traceContent})` : 'off'} · Guard: ${
        this.config.guardEnabled ? `on (fail ${this.config.guardFailMode})` : 'off'
      }`,
      `Memory: ${this.config.memoryMode}${
        this.config.memoryMode === 'inject' ? ' (shared project library)' : ''
      }`,
    );
    if (this.lastDecision) {
      const rule = this.lastDecision.rule ? ` · ${this.lastDecision.rule}` : '';
      lines.push(
        `Last: ${this.lastDecision.decision} ${this.lastDecision.tool}${rule} (${ageLabel(
          Date.now() - this.lastDecision.at,
        )})`,
      );
    }
    if (this.state.lastProbeError) lines.push(`Probe: ${this.state.lastProbeError}`);
    const link = this.sessionLinkFor(sessionId);
    if (link) lines.push(`Session: ${link}`);
    return lines.join('\n');
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.memoryContext.dispose();
    void this.finishDisposal();
  }

  async disposeSession(session: Session): Promise<void> {
    this.memoryContext.forgetSession(session.id);
    try {
      await this.trace.dispose(session);
      await this.exporter?.flush();
    } catch (error) {
      this.logger.warn(`Provon session disposal failed: ${errorMessage(error)}`);
    }
  }

  private async finishDisposal(): Promise<void> {
    try {
      await this.trace.disposeAll();
      await this.exporter?.flush();
      await this.exporter?.drainSpool();
    } catch (error) {
      this.logger.warn(`Provon shutdown flush failed: ${errorMessage(error)}`);
    }
  }

  private startFlushTimer(): void {
    if (this.timer || !this.exporter) return;
    this.timer = setInterval(() => {
      if (!this.canSend) return;
      void this.exporter?.flush();
      void this.exporter?.drainSpool();
    }, this.config.flushIntervalMs);
    this.timer.unref?.();
  }

  private recordTrace(sessionId: string, traceId: string): void {
    this.lastTraceBySession.set(sessionId, traceId);
    if (this.lastTraceBySession.size > 200) {
      const oldest = this.lastTraceBySession.keys().next().value;
      if (oldest) this.lastTraceBySession.delete(oldest);
    }
    this.latestTraceId = traceId;
    this.latestConversationId = this.conversationIdFor(sessionId) ?? sessionId;
  }
}

function createLogger(ctx: Context): Logger {
  const service = ctx.logger;
  if (!service) return noopLogger;
  try {
    return service('provon');
  } catch {
    return noopLogger;
  }
}

const noopLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
};

function ageLabel(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return `${hours}h ago`;
}

function isGatewayBaseUrl(value: string): boolean {
  try {
    return /(^|\/)gateway(\/|$)/.test(new URL(value).pathname);
  } catch {
    return false;
  }
}

function asciiHeader(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && /^[\x20-\x7E]+$/.test(trimmed) ? trimmed : undefined;
}
