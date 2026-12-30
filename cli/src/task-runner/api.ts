import type {
  TaskRunnerCapabilities,
  TaskRunnerView,
  AgentTaskRun,
  AgentTaskRunClaim,
  AgentTaskMessageKind,
  AgentTaskQuestion,
} from '@provon/tasks/tasks';
import { CliApiError, errorMessage } from '../cli-errors.js';

export interface RunnerApiOptions {
  apiUrl: string;
  fetchImpl: typeof fetch;
}

export interface RunnerRegistration {
  runner: TaskRunnerView;
}

export interface RunnerHeartbeat {
  runner: TaskRunnerView;
  cancel_run_ids: string[];
  next_heartbeat_ms: number;
}

export interface RunnerClaimResponse {
  runs: AgentTaskRunClaim[];
  wake_seq: number;
}

export interface RunnerRunResponse {
  run: AgentTaskRun;
}

export interface RunnerQuestionResponse {
  run: AgentTaskRun;
  question: AgentTaskQuestion;
}

export interface RunnerMessagePayload {
  seq: number;
  kind: AgentTaskMessageKind;
  payload: Record<string, unknown>;
}

export interface CreatedProjectKey {
  id: string;
  secretKey: string;
  projectId: string;
}

/**
 * HTTP client used by the runner. Every call carries the runner's own
 * project API key (`tasks:run`, plus `guard:invoke`, `telemetry:ingest`,
 * `memory:read`, and `checks:read` for the agent's Provon integration) except
 * key provisioning, which uses the profile's user credential once.
 */
export class RunnerApi {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: RunnerApiOptions) {
    this.baseUrl = options.apiUrl.replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl;
  }

  registerRunner(
    token: string,
    projectId: string,
    body: {
      device_id: string;
      device_name: string;
      agent: string;
      agent_version: string | null;
      capabilities: TaskRunnerCapabilities;
    },
  ): Promise<RunnerRegistration> {
    return this.request('POST', this.projectPath(projectId, '/runners/register'), token, {
      json: body,
    });
  }

  heartbeat(token: string, projectId: string, runnerId: string): Promise<RunnerHeartbeat> {
    return this.request(
      'POST',
      this.projectPath(projectId, `/runners/${encodeURIComponent(runnerId)}/heartbeat`),
      token,
      { json: {} },
    );
  }

  deregister(token: string, projectId: string, runnerId: string): Promise<{ ok: boolean }> {
    return this.request(
      'POST',
      this.projectPath(projectId, `/runners/${encodeURIComponent(runnerId)}/deregister`),
      token,
      { json: {} },
    );
  }

  claimRuns(
    token: string,
    projectId: string,
    runnerId: string,
    body: {
      max_runs: number;
      wait_ms: number;
      since_wake_seq?: number;
      held_run_ids?: string[];
    },
    signal?: AbortSignal,
  ): Promise<RunnerClaimResponse> {
    return this.request(
      'POST',
      this.projectPath(projectId, `/runners/${encodeURIComponent(runnerId)}/runs/claim`),
      token,
      { json: body, ...(signal ? { signal } : {}) },
    );
  }

  startRun(
    token: string,
    projectId: string,
    runnerId: string,
    runId: string,
  ): Promise<RunnerRunResponse> {
    return this.request('POST', this.runPath(projectId, runnerId, runId, 'start'), token, {
      json: {},
    });
  }

  reportMessages(
    token: string,
    projectId: string,
    runnerId: string,
    runId: string,
    messages: readonly RunnerMessagePayload[],
  ): Promise<{ accepted: number }> {
    return this.request('POST', this.runPath(projectId, runnerId, runId, 'messages'), token, {
      json: { messages },
    });
  }

  completeRun(
    token: string,
    projectId: string,
    runnerId: string,
    runId: string,
    result: Record<string, unknown>,
  ): Promise<RunnerRunResponse> {
    return this.request('POST', this.runPath(projectId, runnerId, runId, 'complete'), token, {
      json: { result },
    });
  }

  failRun(
    token: string,
    projectId: string,
    runnerId: string,
    runId: string,
    failureReason: string,
    errorMessage: string,
    checkpoint?: Record<string, unknown>,
  ): Promise<RunnerRunResponse> {
    return this.request('POST', this.runPath(projectId, runnerId, runId, 'fail'), token, {
      json: {
        failure_reason: failureReason,
        error: errorMessage,
        ...(checkpoint ? { result: checkpoint } : {}),
      },
    });
  }

  askQuestion(
    token: string,
    projectId: string,
    runnerId: string,
    runId: string,
    text: string,
    result: Record<string, unknown>,
  ): Promise<RunnerQuestionResponse> {
    return this.request('POST', this.runPath(projectId, runnerId, runId, 'question'), token, {
      json: { text, result },
    });
  }

  cancelRunAck(
    token: string,
    projectId: string,
    runnerId: string,
    runId: string,
    checkpoint?: Record<string, unknown>,
  ): Promise<RunnerRunResponse> {
    return this.request('POST', this.runPath(projectId, runnerId, runId, 'cancel-ack'), token, {
      json: checkpoint ? { result: checkpoint } : {},
    });
  }

  /** Enabled project check rules rendered as session context for the agent. */
  getCheckContext(token: string, projectId: string): Promise<{ context?: string | null }> {
    return this.request('GET', this.projectPath(projectId, '/checks/context'), token, {
      signal: AbortSignal.timeout(3_000),
    });
  }

  async downloadAttachment(
    token: string,
    projectId: string,
    runnerId: string,
    runId: string,
    attachmentId: string,
  ): Promise<{ contentType: string; bytes: Uint8Array }> {
    const path = this.runPath(
      projectId,
      runnerId,
      runId,
      `attachments/${encodeURIComponent(attachmentId)}`,
    );
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: 'GET',
        headers: { authorization: `Bearer ${token}`, accept: 'image/*' },
      });
    } catch (error) {
      throw new CliApiError(`Network request failed: ${errorMessage(error)}`, {
        code: 'api.network_error',
        retryable: true,
      });
    }
    if (!response.ok) {
      const text = await response.text();
      const body = parseJson(text);
      const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
      const rawError = record?.['error'];
      const errorRecord =
        rawError && typeof rawError === 'object' ? (rawError as Record<string, unknown>) : null;
      const message =
        (typeof errorRecord?.['message'] === 'string' && errorRecord['message']) ||
        (typeof record?.['message'] === 'string' && record['message']) ||
        `Request failed with status ${response.status}`;
      throw new CliApiError(message, {
        status: response.status,
        code: typeof errorRecord?.['code'] === 'string' ? errorRecord['code'] : undefined,
        body: body ?? text,
      });
    }
    return {
      contentType: response.headers.get('content-type') ?? 'application/octet-stream',
      bytes: new Uint8Array(await response.arrayBuffer()),
    };
  }

  createProjectApiKey(
    token: string,
    projectId: string,
    body: { name: string; capabilities: string[] },
  ): Promise<CreatedProjectKey> {
    return this.request('POST', this.projectPath(projectId, '/api-keys'), token, { json: body });
  }

  revokeProjectApiKey(token: string, projectId: string, keyId: string): Promise<{ ok: boolean }> {
    return this.request(
      'DELETE',
      this.projectPath(projectId, `/api-keys/${encodeURIComponent(keyId)}`),
      token,
      {},
    );
  }

  private projectPath(projectId: string, suffix: string): string {
    return `/v1/projects/${encodeURIComponent(projectId)}${suffix}`;
  }

  private runPath(projectId: string, runnerId: string, runId: string, action: string): string {
    return this.projectPath(
      projectId,
      `/runners/${encodeURIComponent(runnerId)}/runs/${encodeURIComponent(runId)}/${action}`,
    );
  }

  private async request<T>(
    method: string,
    path: string,
    token: string,
    init: { json?: unknown; signal?: AbortSignal },
  ): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
          'content-type': 'application/json',
        },
        ...(init.json === undefined ? {} : { body: JSON.stringify(init.json) }),
        ...(init.signal ? { signal: init.signal } : {}),
      });
    } catch (error) {
      if (init.signal?.aborted) {
        throw new CliApiError('Request aborted.', { code: 'api.aborted', retryable: true });
      }
      throw new CliApiError(`Network request failed: ${errorMessage(error)}`, {
        code: 'api.network_error',
        retryable: true,
      });
    }
    const text = await response.text();
    const body = parseJson(text);
    if (!response.ok) {
      const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
      const rawError = record?.['error'];
      const errorRecord =
        rawError && typeof rawError === 'object' ? (rawError as Record<string, unknown>) : null;
      const message =
        (typeof errorRecord?.['message'] === 'string' && errorRecord['message']) ||
        (typeof record?.['message'] === 'string' && record['message']) ||
        `Request failed with status ${response.status}`;
      throw new CliApiError(message, {
        status: response.status,
        code: typeof errorRecord?.['code'] === 'string' ? errorRecord['code'] : undefined,
        body: body ?? text,
      });
    }
    return body as T;
  }
}

function parseJson(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
