import type { AttributeValue, OTelSpan } from '@provon/telemetry-schema';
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
import { errorMessage } from './content.js';
import { traceLink } from './endpoints.js';
import { SpanExporter } from './exporter.js';
import { ToolGuard, buildGuardFallbackSpan, type LastGuardDecision } from './guard.js';
import type { GuardDecisionRecord } from './guard-record.js';
import { MemoryContextCache } from './memory-injection.js';
import { SpanSpool } from './spool.js';
import { TraceManager } from './trace-manager.js';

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
  readonly memoryContext: MemoryContextCache;
  readonly state: RuntimeState = { ready: false, invalidKey: false };

  private timer: ReturnType<typeof setInterval> | undefined;
  private lastDecision: LastGuardDecision | undefined;
  private readonly lastTraceBySession = new Map<string, string>();
  private latestTraceId: string | undefined;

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
    this.memoryContext = new MemoryContextCache(
      (query) => (this.client ? this.client.fetchMemoryContext(query) : Promise.resolve(null)),
      this.logger,
    );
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

  traceLinkFor(sessionId?: string): string | undefined {
    const traceId = sessionId ? this.lastTraceBySession.get(sessionId) : this.latestTraceId;
    if (!traceId) return undefined;
    const project = this.state.projectSlug ?? this.state.projectId ?? this.config.projectId;
    if (!project) return undefined;
    return traceLink(this.config.workbenchUrl, project, traceId);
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
        this.config.memoryMode === 'inject' || this.config.memoryMode === 'both'
          ? ' (project context auto-injected)'
          : ''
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
    const link = this.traceLinkFor(sessionId);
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
