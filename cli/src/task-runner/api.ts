import type {
  TaskRunnerCapabilities,
  TaskRunnerCheck,
  TaskRunnerCheckResult,
  TaskRunnerLaunchProfile,
  TaskRunnerModelDiscovery,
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

export type RunnerLaunchProfile = TaskRunnerLaunchProfile;
export type RunnerModelDiscovery = TaskRunnerModelDiscovery;
export type RunnerCapabilities = TaskRunnerCapabilities;
export type RunnerCheck = TaskRunnerCheck;
export type RegisteredRunnerView = TaskRunnerView;
export type RunnerCheckResult = TaskRunnerCheckResult;

/** Claims always carry the launch snapshot active when work was dispatched. */
export type ClaimedAgentTaskRun = AgentTaskRunClaim;

export interface RunnerRegistration {
  runner: RegisteredRunnerView;
}

export interface RunnerHeartbeat {
  runner: RegisteredRunnerView;
  cancel_run_ids: string[];
  next_heartbeat_ms: number;
  check: RunnerCheck | null;
}

export interface RunnerClaimResponse {
  runs: ClaimedAgentTaskRun[];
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

export interface CreatedOrganizationKey {
  id: string;
  secretKey: string;
  organizationId: string;
  scope: string;
}

/**
 * Runner requests carry the organization API key with `tasks:run`.
 * Key provisioning uses the profile's user credential.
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
    body: {
      device_id: string;
      device_name: string;
      agent: string;
      agent_version: string | null;
      capabilities: RunnerCapabilities;
      agent_credential_key_id: string | null;
    },
  ): Promise<RunnerRegistration> {
    return this.request('POST', '/v1/runners/register', token, {
      json: body,
    });
  }

  heartbeat(token: string, runnerId: string): Promise<RunnerHeartbeat> {
    return this.request('POST', `/v1/runners/${encodeURIComponent(runnerId)}/heartbeat`, token, {
      json: {},
    });
  }

  reportCheckResult(
    token: string,
    runnerId: string,
    checkId: string,
    body: { result: RunnerCheckResult | null; error: string | null },
  ): Promise<{ check: RunnerCheck }> {
    return this.request(
      'POST',
      `/v1/runners/${encodeURIComponent(runnerId)}/checks/${encodeURIComponent(checkId)}/result`,
      token,
      { json: body },
    );
  }

  deregister(token: string, runnerId: string): Promise<{ ok: boolean }> {
    return this.request('POST', `/v1/runners/${encodeURIComponent(runnerId)}/deregister`, token, {
      json: {},
    });
  }

  claimRuns(
    token: string,
    runnerId: string,
    body: {
      max_runs: number;
      wait_ms: number;
      since_wake_seq?: number;
      held_run_ids?: string[];
    },
    signal?: AbortSignal,
  ): Promise<RunnerClaimResponse> {
    return this.request('POST', `/v1/runners/${encodeURIComponent(runnerId)}/runs/claim`, token, {
      json: body,
      ...(signal ? { signal } : {}),
    });
  }

  startRun(
    token: string,
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
  ): Promise<RunnerRunResponse> {
    return this.request('POST', this.runPath(projectId, runnerId, runId, 'start'), token, {
      json: { attempt },
    });
  }

  reportMessages(
    token: string,
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
    messages: readonly RunnerMessagePayload[],
  ): Promise<{ accepted: number }> {
    return this.request('POST', this.runPath(projectId, runnerId, runId, 'messages'), token, {
      json: { attempt, messages },
    });
  }

  completeRun(
    token: string,
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
    result: Record<string, unknown>,
  ): Promise<RunnerRunResponse> {
    return this.request('POST', this.runPath(projectId, runnerId, runId, 'complete'), token, {
      json: { attempt, result },
    });
  }

  failRun(
    token: string,
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
    failureReason: string,
    errorMessage: string,
    checkpoint?: Record<string, unknown>,
  ): Promise<RunnerRunResponse> {
    return this.request('POST', this.runPath(projectId, runnerId, runId, 'fail'), token, {
      json: {
        attempt,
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
    attempt: number,
    text: string,
    result: Record<string, unknown>,
  ): Promise<RunnerQuestionResponse> {
    return this.request('POST', this.runPath(projectId, runnerId, runId, 'question'), token, {
      json: { attempt, text, result },
    });
  }

  cancelRunAck(
    token: string,
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
    checkpoint?: Record<string, unknown>,
  ): Promise<RunnerRunResponse> {
    return this.request('POST', this.runPath(projectId, runnerId, runId, 'cancel-ack'), token, {
      json: { attempt, ...(checkpoint ? { result: checkpoint } : {}) },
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

  createOrganizationApiKey(
    token: string,
    organizationId: string,
    body: { name: string; capabilities: string[]; scope: 'org' },
  ): Promise<CreatedOrganizationKey> {
    return this.request('POST', this.organizationPath(organizationId, '/api-keys'), token, {
      json: body,
    });
  }

  revokeOrganizationApiKey(
    token: string,
    organizationId: string,
    keyId: string,
  ): Promise<{ ok: boolean }> {
    return this.request(
      'DELETE',
      this.organizationPath(organizationId, `/api-keys/${encodeURIComponent(keyId)}`),
      token,
      {},
    );
  }

  private organizationPath(organizationId: string, suffix: string): string {
    return `/v1/organizations/${encodeURIComponent(organizationId)}${suffix}`;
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
