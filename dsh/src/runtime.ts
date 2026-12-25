import type { AttributeValue, OTelSpan } from '@provon/telemetry-schema';
import type { MemoryKind } from '@provon/memory';
import path from 'node:path';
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
import { sessionLink } from './endpoints.js';
import { SpanExporter } from './exporter.js';
import { ToolGuard, buildGuardFallbackSpan, type LastGuardDecision } from './guard.js';
import type { GuardDecisionRecord } from './guard-record.js';
import { MemoryFileStore, resolveMemoryFilePath } from './memory-file.js';
import { SessionMemoryContext } from './memory-session-context.js';
import { MemorySyncEngine, type MemorySyncOutcome } from './memory-sync-engine.js';
import { JsonMemorySyncStateStore, memorySyncStatePath } from './memory-sync-state.js';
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
  readonly memoryContext: SessionMemoryContext;
  readonly state: RuntimeState = { ready: false, invalidKey: false };

  private timer: ReturnType<typeof setInterval> | undefined;
  private lastDecision: LastGuardDecision | undefined;
  private readonly lastTraceBySession = new Map<string, string>();
  private latestTraceId: string | undefined;
  private latestConversationId: string | undefined;
  private readonly syncEngines = new Map<string, MemorySyncEngine>();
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
    this.memoryContext = new SessionMemoryContext(async (sessionId, cwdHint) => {
      await this.waitForProjectReady();
      const hintedCwd = cwdHint?.trim();
      if (hintedCwd) this.trace.rememberCwd(sessionId, hintedCwd);
      const cwd = hintedCwd || this.sessionCwd(sessionId);
      const filePath = resolveMemoryFilePath(cwd, this.config.memoryFile);
      if (!filePath) return [];
      // Reconcile file ↔ DB once per session before freezing the baseline, but
      // never let a slow API hold the first turn beyond the warm budget: the
      // local file is the authoritative injection layer and the reconciliation
      // keeps running in the background after the deadline.
      await this.boundedMemoryReconcile(filePath);
      return new MemoryFileStore(filePath, this.logger).listEntries();
    }, this.logger);
  }

  /** Maximum time the first-turn snapshot waits for the remote reconciliation. */
  private static readonly MEMORY_WARM_BUDGET_MS = 3_000;

  private async boundedMemoryReconcile(filePath: string): Promise<void> {
    const engine = this.memorySyncEngineFor(filePath);
    await Promise.race([
      engine.reconcile().catch((error) => {
        this.logger.debug?.(`provon memory warm sync failed: ${errorMessage(error)}`);
      }),
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ProvonRuntime.MEMORY_WARM_BUDGET_MS);
        timer.unref?.();
      }),
    ]);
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

  /** Resolve the MEMORY.md path for a session (used by injection and /provon remember). */
  memoryFilePathFor(sessionId?: string): string | undefined {
    return resolveMemoryFilePath(this.sessionCwd(sessionId), this.config.memoryFile);
  }

  /** One reconciler per absolute MEMORY.md path, serializing its syncs. */
  private memorySyncEngineFor(filePath: string): MemorySyncEngine {
    const existing = this.syncEngines.get(filePath);
    if (existing) return existing;
    const engine = new MemorySyncEngine({
      file: new MemoryFileStore(filePath, this.logger),
      remote: this.client,
      state: new JsonMemorySyncStateStore(this.memoryStatePathFor(filePath)),
      logger: this.logger,
      onUnauthorized: () => this.markInvalidKey(),
    });
    this.syncEngines.set(filePath, engine);
    return engine;
  }

  private memoryStatePathFor(filePath: string): string {
    const dataDir = path.dirname(this.config.spoolDir);
    return memorySyncStatePath(dataDir, filePath);
  }

  /** Structured explicit-write entry point for `/provon remember`. */
  async rememberMemory(
    sessionId: string | undefined,
    input: { kind: MemoryKind; content: string },
  ) {
    const filePath = this.memoryFilePathFor(sessionId);
    if (!filePath) throw new Error('No workspace directory is known for this session.');
    const store = new MemoryFileStore(filePath, this.logger);
    const saved = await store.remember(input);
    const sync = await this.reconcileAfterWrite(filePath);

    // The server holds a global deletion tombstone for this exact statement:
    // roll back the just-written local bullet so the deletion stays sticky and
    // no zombie memory is injected on this machine.
    const blockedByTombstone = sync.tombstoned.includes(saved.fingerprint);
    if (blockedByTombstone) {
      await store.forget(saved.fingerprint).catch((error) => {
        this.logger.warn?.(`Provon memory tombstone rollback failed: ${errorMessage(error)}`);
      });
    }
    return { ...saved, sync, blockedByTombstone };
  }

  /** List the entries currently parseable from the session MEMORY.md. */
  async listMemories(sessionId: string | undefined) {
    const filePath = this.memoryFilePathFor(sessionId);
    if (!filePath) throw new Error('No workspace directory is known for this session.');
    const entries = await new MemoryFileStore(filePath, this.logger).listEntries();
    return { filePath, entries };
  }

  /**
   * Remove one entry by fingerprint and reconcile tombstones with the remote.
   * With `global`, the shared project row is deleted first (which records a
   * server tombstone); a remote auth/network failure aborts before the local
   * file is touched so the two scopes never silently diverge.
   */
  async forgetMemory(
    sessionId: string | undefined,
    fingerprint: string,
    options: { global?: boolean } = {},
  ) {
    const filePath = this.memoryFilePathFor(sessionId);
    if (!filePath) throw new Error('No workspace directory is known for this session.');

    let globalDelete: { attempted: boolean; resolved: boolean } = {
      attempted: false,
      resolved: false,
    };
    if (options.global) {
      globalDelete = await this.deleteGlobalMemory(filePath, fingerprint);
    }

    const store = new MemoryFileStore(filePath, this.logger);
    const removed = await store.forget(fingerprint);
    if (!removed.removed) return { ...removed, sync: null, globalDelete };
    const sync = await this.reconcileAfterWrite(filePath);
    return { ...removed, sync, globalDelete };
  }

  /** Resolve the shared memory id for a fingerprint and DELETE it. */
  private async deleteGlobalMemory(
    filePath: string,
    fingerprint: string,
  ): Promise<{ attempted: boolean; resolved: boolean }> {
    if (!this.client) {
      throw new Error('Global delete needs a connected Provon project key (set apiKey/apiKeyEnv).');
    }
    // Pulled entries carry the server id in their provenance anchor.
    const entries = await new MemoryFileStore(filePath, this.logger).listEntries();
    const anchorSource = entries.find((entry) => entry.fingerprint === fingerprint)?.source;
    const anchorId = anchorSource?.startsWith('provon:')
      ? anchorSource.slice('provon:'.length)
      : undefined;

    let memoryId = anchorId;
    if (!memoryId) {
      const remote = await this.client.listMemories();
      memoryId = remote.find((record) => record.fingerprint === fingerprint)?.id;
    }
    if (!memoryId) {
      // Already absent from the store (deleted/never pushed). The local
      // removal still proceeds; there is no row to tombstone.
      return { attempted: true, resolved: false };
    }
    try {
      await this.client.deleteMemory(memoryId);
    } catch (error) {
      // DELETE is idempotent for this use case: the row was already removed
      // (Workbench/another workspace), so the deletion intent is satisfied
      // and the local bullet can still be removed. Other statuses (401/403/
      // network) propagate so the local file is left untouched.
      if ((error as { status?: unknown } | null)?.status !== 404) throw error;
      this.logger.debug?.(`Provon memory global delete: ${memoryId} already absent (404).`);
    }
    return { attempted: true, resolved: true };
  }

  /** Reconcile after a local mutation; a sync failure never undoes the write. */
  private async reconcileAfterWrite(filePath: string): Promise<MemorySyncOutcome> {
    try {
      return await this.memorySyncEngineFor(filePath).reconcile();
    } catch (error) {
      const message = errorMessage(error);
      this.logger.warn(`Provon memory sync failed after write: ${message}`);
      return {
        synced: false,
        pulled: 0,
        pushed: 0,
        pushForbidden: false,
        unauthorized: false,
        remoteReachable: false,
        skippedInvalid: 0,
        tombstoned: [],
        conflicts: 0,
        error: message,
      };
    }
  }

  /** One-line last-sync health for `/provon status`; null when nothing to show. */
  async memoryStatusLine(sessionId?: string): Promise<string | null> {
    if (this.config.memoryMode !== 'inject') return null;
    const filePath = this.memoryFilePathFor(sessionId);
    if (!filePath) return null;
    const state = await new JsonMemorySyncStateStore(this.memoryStatePathFor(filePath)).load();
    // A missing write scope is a durable mode, not a transient failure: present
    // it as pull-only even though the failed attempt also recorded lastError.
    if (state.pushForbidden) return 'Memory sync: pull only (project key lacks memory:write).';
    if (state.lastError) return `Memory sync: last error — ${state.lastError}`;
    if (state.lastSyncAt) {
      return `Memory sync: last reconciled ${ageLabel(Date.now() - state.lastSyncAt)}.`;
    }
    return null;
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
        this.config.memoryMode === 'inject' ? ` (${this.config.memoryFile} + DB sync)` : ''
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
