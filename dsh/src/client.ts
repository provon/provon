import { encodeOtlpTraceExport } from '@provon/observability/otlp/encode';
import {
  guardReviewActionHashMatches,
  parseGuardReview,
  parseGuardReviewMode,
  type GuardReviewDecision,
} from '@provon/guardrails/agent-tool-review';
import { pendingToolCall as buildPendingToolCall } from '@provon/guardrails/tool-action';
import type { PendingToolAction } from '@provon/guardrails/types';
import type { OTelSpan } from '@provon/telemetry-schema';
import type { MemoryKind, MemoryRecord } from '@provon/memory';
import type { ReviewTranscriptEntry } from './conversation-window.js';
import { asRecord, stringField } from './content.js';
import { guardEndpoint, projectsEndpoint } from './endpoints.js';

export interface GuardAssessment {
  outcome: GuardReviewDecision;
  riskLevel: string;
  userAuthorization: string;
  pDeny: number;
}

export interface GuardEvaluation {
  decision: GuardReviewDecision;
  status: string;
  mode: 'off' | 'enforce';
  matched: boolean;
  wouldBlock: boolean;
  wouldAsk: boolean;
  assessment: GuardAssessment | null;
  rule: { pluginId: string; action: string; category?: string } | null;
  reason: string | null;
  /** Opaque server watermark to echo on the next delta; null when absent. */
  cursor: string | null;
}

export interface GuardRequest {
  toolName: string;
  arguments: unknown;
  /** Stable conversation identity; identical to the OTLP gen_ai.conversation.id. */
  conversationId: string;
  /** Last cursor from the server for this conversation. */
  cursor?: string | null;
  /** New entries since the last acknowledged send. */
  delta?: readonly ReviewTranscriptEntry[];
  retainedUserInstructions?: readonly string[];
  isCompacted?: boolean;
  cwd?: string;
  /**
   * The turn trace the guard decision belongs to. Sending it lets the server
   * attach its model-review spans to that trace instead of creating a trace.
   */
  trace?: { traceId: string; parentSpanId: string };
  /** Caller cancellation; aborts the decision with the tool call. */
  signal?: AbortSignal;
}

export interface ProjectProbe {
  projectId?: string;
  projectSlug?: string;
  projectName?: string;
}

export class ProvonHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ProvonHttpError';
  }
}

export interface ProvonClientOptions {
  apiOrigin: string;
  otelOrigin: string;
  apiKey: string;
  projectId?: string;
  guardTimeoutMs: number;
}

/** Wire shape for the POST /memories/sync push. */
export interface FileSyncEntryWire {
  kind: MemoryKind;
  content: string;
  topics?: string[];
  confidence?: number;
  source?: string;
  /** Stable server row id for an anchored file edit. */
  id?: string;
}

/** Thin HTTP client for the three Provon boundaries this plugin uses. */
export class ProvonClient {
  private projectId?: string;

  constructor(private readonly options: ProvonClientOptions) {
    this.projectId = options.projectId;
  }

  updateProjectId(projectId: string | undefined): void {
    if (projectId) this.projectId = projectId;
  }

  getProjectId(): string | undefined {
    return this.projectId;
  }

  /** Validate the key and discover its project. */
  async probe(): Promise<ProjectProbe> {
    const response = await fetch(projectsEndpoint(this.options.apiOrigin), {
      method: 'GET',
      headers: this.headers(),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      throw new ProvonHttpError(response.status, `Provon returned HTTP ${response.status}.`);
    }
    const body = (await response.json()) as unknown;
    const projects = Array.isArray(body) ? body : [];
    const first = asRecord(projects[0]);
    return {
      projectId: stringField(first, 'id'),
      projectSlug: stringField(first, 'slug'),
      projectName: stringField(first, 'name'),
    };
  }

  async evaluate(input: GuardRequest): Promise<GuardEvaluation> {
    const pending = pendingToolCall(input);
    const response = await fetch(guardEndpoint(this.options.apiOrigin), {
      method: 'POST',
      headers: {
        ...this.headers(),
        'content-type': 'application/json',
        ...(input.trace
          ? {
              'x-otel-trace-id': input.trace.traceId,
              'x-otel-parent-span-id': input.trace.parentSpanId,
            }
          : {}),
      },
      body: JSON.stringify({
        source: 'dsh',
        conversationId: input.conversationId,
        ...(input.cursor ? { cursor: input.cursor } : {}),
        delta: input.delta ?? [],
        ...(input.retainedUserInstructions
          ? { retainedUserInstructions: input.retainedUserInstructions }
          : {}),
        ...(input.isCompacted === true ? { isCompacted: true } : {}),
        toolCall: pending,
        ...(input.cwd ? { workspace: { cwd: input.cwd } } : {}),
      }),
      signal: input.signal
        ? AbortSignal.any([input.signal, AbortSignal.timeout(this.options.guardTimeoutMs)])
        : AbortSignal.timeout(this.options.guardTimeoutMs),
    });

    if (!response.ok) {
      throw new ProvonHttpError(response.status, `Provon guard returned HTTP ${response.status}.`);
    }

    const rawBody: unknown = await response.json();
    const body = asRecord(rawBody);
    const cursor = stringField(body, 'cursor') ?? null;
    // The action hash is the server's echo of what it reviewed. A mismatch
    // means the decision was not made for this action, so it must not run.
    if (
      !(await guardReviewActionHashMatches(
        body?.actionHash,
        actionForHash(pending, input.toolName),
      ))
    ) {
      return {
        decision: 'deny',
        status: 'failed',
        mode: parseGuardReviewMode(body?.mode),
        matched: false,
        wouldBlock: true,
        wouldAsk: false,
        assessment: null,
        rule: null,
        reason: 'Provon guard returned a decision for a different action.',
        cursor,
      };
    }
    // A decision the client cannot recognize is a protocol/integrity failure,
    // not an allow: let the guard map it through the configured fail mode.
    const review = parseGuardReview(rawBody);
    if (!review) {
      throw new Error(`Provon returned an unrecognized guard decision: ${String(body?.decision)}`);
    }
    return {
      decision: review.decision,
      status: review.status,
      mode: review.mode,
      matched: review.matched,
      wouldBlock: review.wouldBlock,
      wouldAsk: review.wouldAsk,
      assessment: review.assessment
        ? {
            outcome: review.assessment.outcome,
            riskLevel: review.assessment.riskLevel,
            userAuthorization: review.assessment.userAuthorization,
            pDeny: review.assessment.pDeny,
          }
        : null,
      rule: review.rule
        ? {
            pluginId: review.rule.pluginId,
            action: review.rule.action,
            ...(review.rule.category ? { category: review.rule.category } : {}),
          }
        : null,
      reason: review.reason,
      cursor: review.cursor,
    };
  }

  /**
   * All project memories for file ↔ DB reconciliation. The management
   * endpoint caps each page at 200, so this pages through every offset: a
   * truncated set would make an old anchored row unresolvable and turn an
   * anchored file edit into a duplicate insert. Terminates on a short page or
   * when a page contributes no new ids (defends against a server that ignores
   * offset and would otherwise loop forever).
   */
  async listMemories(timeoutMs = 4_000): Promise<MemoryRecord[]> {
    if (!this.projectId) return [];
    const pageSize = 200;
    const all: MemoryRecord[] = [];
    const seenIds = new Set<string>();
    let offset = 0;
    for (;;) {
      const url =
        `${this.options.apiOrigin}/v1/projects/${encodeURIComponent(this.projectId)}` +
        `/memories?limit=${pageSize}&offset=${offset}`;
      const response = await fetch(url, {
        method: 'GET',
        headers: this.headers(),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        throw new ProvonHttpError(
          response.status,
          `Provon memories returned HTTP ${response.status}.`,
        );
      }
      const body = asRecord(await response.json());
      const page = Array.isArray(body?.['memories']) ? (body!['memories'] as MemoryRecord[]) : [];
      let fresh = 0;
      for (const memory of page) {
        const id = typeof memory?.id === 'string' ? memory.id : '';
        if (id && seenIds.has(id)) continue;
        if (id) seenIds.add(id);
        all.push(memory);
        fresh += 1;
      }
      if (page.length < pageSize || fresh === 0) break;
      offset += pageSize;
    }
    return all;
  }

  /** Push MEMORY.md statements to the shared store; requires memory:write. */
  async syncMemories(
    entries: readonly FileSyncEntryWire[],
    timeoutMs = 5_000,
  ): Promise<{
    upserted: number;
    tombstonedFingerprints: string[];
    conflictedFingerprints: string[];
    synced: Array<{ id: string; fingerprint: string }>;
  }> {
    if (!this.projectId) throw new ProvonHttpError(0, 'Project id is not resolved.');
    const url =
      `${this.options.apiOrigin}/v1/projects/${encodeURIComponent(this.projectId)}` +
      '/memories/sync';
    const response = await fetch(url, {
      method: 'POST',
      headers: { ...this.headers(), 'content-type': 'application/json' },
      body: JSON.stringify({ entries }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      throw new ProvonHttpError(
        response.status,
        `Provon memory sync returned HTTP ${response.status}.`,
      );
    }
    const body = asRecord(await response.json());
    const stringList = (key: string): string[] =>
      Array.isArray(body?.[key])
        ? (body![key] as unknown[]).filter((x): x is string => typeof x === 'string')
        : [];
    const synced = Array.isArray(body?.['synced'])
      ? (body!['synced'] as unknown[])
          .map((item) => asRecord(item))
          .filter((item): item is Record<string, unknown> => item !== null)
          .map((item) => ({
            id: typeof item['id'] === 'string' ? (item['id'] as string) : '',
            fingerprint:
              typeof item['fingerprint'] === 'string' ? (item['fingerprint'] as string) : '',
          }))
          .filter((item) => item.id && item.fingerprint)
      : [];
    return {
      upserted: typeof body?.['upserted'] === 'number' ? body['upserted'] : 0,
      tombstonedFingerprints: stringList('tombstonedFingerprints'),
      conflictedFingerprints: stringList('conflictedFingerprints'),
      synced,
    };
  }

  /** Globally delete one project memory (writes a server tombstone). */
  async deleteMemory(memoryId: string, timeoutMs = 5_000): Promise<void> {
    if (!this.projectId) throw new ProvonHttpError(0, 'Project id is not resolved.');
    const url =
      `${this.options.apiOrigin}/v1/projects/${encodeURIComponent(this.projectId)}` +
      `/memories/${encodeURIComponent(memoryId)}`;
    const response = await fetch(url, {
      method: 'DELETE',
      headers: this.headers(),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      throw new ProvonHttpError(
        response.status,
        `Provon memory delete returned HTTP ${response.status}.`,
      );
    }
  }

  async exportSpans(spans: readonly OTelSpan[]): Promise<void> {
    if (spans.length === 0) return;
    const payload = encodeOtlpTraceExport(spans);
    const response = await fetch(`${this.options.otelOrigin}/traces`, {
      method: 'POST',
      headers: { ...this.headers(), 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      throw new ProvonHttpError(
        response.status,
        `Provon OTLP ingest returned HTTP ${response.status}.`,
      );
    }
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.options.apiKey}`,
    };
    if (this.projectId) headers['x-provon-project-id'] = this.projectId;
    return headers;
  }
}

export function isAuthorizationError(error: unknown): boolean {
  return error instanceof ProvonHttpError && (error.status === 401 || error.status === 403);
}

export function isPayloadTooLargeError(error: unknown): boolean {
  return error instanceof ProvonHttpError && error.status === 413;
}

/**
 * Wire form of the pending action. Classification and target extraction are
 * shared with the CLI so both hosts hash and review the same action identically.
 */
function pendingToolCall(input: GuardRequest): Record<string, unknown> {
  return buildPendingToolCall({
    toolName: input.toolName,
    arguments: input.arguments,
    ...(input.cwd ? { cwd: input.cwd } : {}),
  }) as unknown as Record<string, unknown>;
}

/** The exact action the request asked the server to review, rebuilt for hashing. */
function actionForHash(pending: Record<string, unknown>, toolName: string): PendingToolAction {
  return {
    kind: pending.kind as PendingToolAction['kind'],
    name: toolName,
    arguments: pending.arguments,
    argumentsTruncated: false,
  };
}
