import { encodeOtlpTraceExport } from '@provon/observability/otlp/encode';
import type { OTelSpan } from '@provon/telemetry-schema';
import { asRecord, stringField } from './content.js';
import { guardEndpoint, projectsEndpoint } from './endpoints.js';

export interface GuardEvaluation {
  decision: 'allow' | 'deny';
  mode: 'off' | 'audit' | 'enforce';
  matched: boolean;
  wouldBlock: boolean;
  rule: { pluginId: string; action: string; category?: string } | null;
  reason: string | null;
}

export interface GuardRequest {
  toolName: string;
  arguments: unknown;
  sessionId?: string;
  cwd?: string;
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

/** Thin HTTP client for the three Provon boundaries this plugin uses. */
export class ProvonClient {
  private projectId?: string;

  constructor(private readonly options: ProvonClientOptions) {
    this.projectId = options.projectId;
  }

  updateProjectId(projectId: string | undefined): void {
    if (projectId) this.projectId = projectId;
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
    const response = await fetch(guardEndpoint(this.options.apiOrigin), {
      method: 'POST',
      headers: { ...this.headers(), 'content-type': 'application/json' },
      body: JSON.stringify({
        stage: 'pre_tool_use',
        endpoint: 'chat-completions',
        body: {
          messages: [
            {
              role: 'assistant',
              tool_calls: [
                {
                  type: 'function',
                  function: {
                    name: input.toolName,
                    arguments: JSON.stringify(input.arguments ?? {}),
                  },
                },
              ],
            },
          ],
        },
        source: 'dsh',
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.cwd ? { cwd: input.cwd } : {}),
      }),
      signal: input.signal
        ? AbortSignal.any([input.signal, AbortSignal.timeout(this.options.guardTimeoutMs)])
        : AbortSignal.timeout(this.options.guardTimeoutMs),
    });

    if (!response.ok) {
      throw new ProvonHttpError(response.status, `Provon guard returned HTTP ${response.status}.`);
    }

    const body = asRecord((await response.json()) as unknown);
    if (body?.error === 'evaluation_failed') {
      throw new ProvonHttpError(200, 'Provon guard could not evaluate this tool call.');
    }

    const rule = asRecord(body?.rule);
    return {
      decision: body?.decision === 'deny' ? 'deny' : 'allow',
      mode:
        body?.mode === 'enforce' || body?.mode === 'audit' || body?.mode === 'off'
          ? body.mode
          : 'off',
      matched: body?.matched === true,
      wouldBlock: body?.wouldBlock === true,
      rule: rule
        ? {
            pluginId: stringField(rule, 'pluginId') ?? 'unknown',
            action: stringField(rule, 'action') ?? 'unknown',
            ...(stringField(rule, 'category')
              ? { category: stringField(rule, 'category') as string }
              : {}),
          }
        : null,
      reason: stringField(body, 'reason') ?? null,
    };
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
