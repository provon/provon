import type {
  TaskRunnerView,
  AgentTaskView,
  AgentTaskComment,
  AgentTaskContextRef,
  AgentTaskMessage,
  AgentTaskQuestion,
  AgentTaskRun,
  AgentTaskStatusGroup,
  TaskSourceFolder,
  TaskSourceFolders,
} from '@provon/tasks/tasks';
import type { ApiClient } from './client';
import type { TraceDetailSubjectWire } from './traces';

export function getTaskSourceFolders(
  client: ApiClient,
): Promise<{ bindings: TaskSourceFolders[]; can_configure: boolean }> {
  return client.get('/source-folders');
}

export function updateTaskSourceFolders(
  client: ApiClient,
  deviceId: string,
  folders: TaskSourceFolder[],
): Promise<{ binding: TaskSourceFolders }> {
  return client.put('/source-folders', { device_id: deviceId, folders });
}

export interface CreateAgentTaskRequest {
  runner_id: string;
  prompt: string;
  model: string | null;
  reasoning_effort: string | null;
  context_refs: AgentTaskContextRef[];
}

/** Local task runners registered for this project, with liveness computed by the API. */
export function listTaskRunners(client: ApiClient): Promise<{ runners: TaskRunnerView[] }> {
  return client.get<{ runners: TaskRunnerView[] }>('/runners');
}

export function listAgentTasks(
  client: ApiClient,
  options: { status?: AgentTaskStatusGroup; limit?: number } = {},
): Promise<{ tasks: AgentTaskView[] }> {
  return client.get<{ tasks: AgentTaskView[] }>('/tasks', {
    ...(options.status ? { status: options.status } : {}),
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
  });
}

export function getAgentTask(client: ApiClient, taskId: string): Promise<{ task: AgentTaskView }> {
  return client.get<{ task: AgentTaskView }>(`/tasks/${encodeURIComponent(taskId)}`);
}

export function listAgentTaskRuns(
  client: ApiClient,
  taskId: string,
): Promise<{ runs: AgentTaskRun[] }> {
  return client.get<{ runs: AgentTaskRun[] }>(`/tasks/${encodeURIComponent(taskId)}/runs`);
}

/** One run's run-scoped Trajectory/Tree subject; null when no spans for the run are ingested yet. */
export function getAgentTaskRunTrace(
  client: ApiClient,
  taskId: string,
  runId: string,
  options: { signal?: AbortSignal } = {},
): Promise<{ subject: TraceDetailSubjectWire | null }> {
  return client.get<{ subject: TraceDetailSubjectWire | null }>(
    `/tasks/${encodeURIComponent(taskId)}/runs/${encodeURIComponent(runId)}/trace`,
    undefined,
    { signal: options.signal },
  );
}

export function listAgentTaskMessages(
  client: ApiClient,
  taskId: string,
  options: { run_id?: string; after_seq?: number; limit?: number } = {},
): Promise<{ messages: AgentTaskMessage[] }> {
  return client.get<{ messages: AgentTaskMessage[] }>(
    `/tasks/${encodeURIComponent(taskId)}/messages`,
    {
      ...(options.run_id ? { run_id: options.run_id } : {}),
      ...(options.after_seq !== undefined ? { after_seq: options.after_seq } : {}),
      ...(options.limit !== undefined ? { limit: options.limit } : {}),
    },
  );
}

/** Read every stored message of a run (or the newest run), paging past the server limit. */
export async function loadAgentTaskMessages(
  client: ApiClient,
  taskId: string,
  options: { run_id?: string; after_seq?: number } = {},
): Promise<AgentTaskMessage[]> {
  const pageSize = 1_000;
  const messages: AgentTaskMessage[] = [];
  let afterSeq = options.after_seq ?? 0;
  for (let page = 0; page < 20; page += 1) {
    const result = await listAgentTaskMessages(client, taskId, {
      ...(options.run_id ? { run_id: options.run_id } : {}),
      after_seq: afterSeq,
      limit: pageSize,
    });
    if (result.messages.length === 0) break;
    messages.push(...result.messages);
    afterSeq = Math.max(afterSeq, ...result.messages.map((message) => message.seq));
    if (result.messages.length < pageSize) break;
  }
  return messages;
}

export function getAgentTaskThread(
  client: ApiClient,
  taskId: string,
): Promise<{ comments: AgentTaskComment[]; questions: AgentTaskQuestion[] }> {
  return client.get<{ comments: AgentTaskComment[]; questions: AgentTaskQuestion[] }>(
    `/tasks/${encodeURIComponent(taskId)}/thread`,
  );
}

export function createAgentTask(
  client: ApiClient,
  input: CreateAgentTaskRequest,
  images: readonly File[] = [],
): Promise<{ task: AgentTaskView }> {
  return postTaskMessage<{ task: AgentTaskView }>(
    client,
    '/tasks',
    {
      runner_id: input.runner_id,
      prompt: input.prompt,
      model: input.model,
      reasoning_effort: input.reasoning_effort,
      context_refs: input.context_refs,
    },
    {
      runner_id: input.runner_id,
      prompt: input.prompt,
      ...(input.model ? { model: input.model } : {}),
      ...(input.reasoning_effort ? { reasoning_effort: input.reasoning_effort } : {}),
      ...(input.context_refs.length > 0
        ? { context_refs: JSON.stringify(input.context_refs) }
        : {}),
    },
    images,
  );
}

export function cancelAgentTask(
  client: ApiClient,
  taskId: string,
): Promise<{ task: AgentTaskView }> {
  return client.post<{ task: AgentTaskView }>(`/tasks/${encodeURIComponent(taskId)}/cancel`);
}

async function postTaskMessage<T>(
  client: ApiClient,
  path: string,
  jsonBody: Record<string, unknown>,
  textFields: Record<string, string>,
  images: readonly File[],
): Promise<T> {
  if (images.length === 0) return client.post<T>(path, jsonBody);
  const form = new FormData();
  for (const [key, value] of Object.entries(textFields)) {
    form.append(key, value);
  }
  for (const image of images) {
    form.append('images', image, image.name);
  }
  const response = await client.rawRequest('POST', path, { body: form });
  return client.parseResponse<T>(response);
}

export function addAgentTaskComment(
  client: ApiClient,
  taskId: string,
  body: string,
  images: readonly File[] = [],
  replyToCommentId: string | null = null,
): Promise<{ comment: AgentTaskComment; task: AgentTaskView }> {
  return postTaskMessage<{ comment: AgentTaskComment; task: AgentTaskView }>(
    client,
    `/tasks/${encodeURIComponent(taskId)}/comments`,
    {
      body,
      ...(replyToCommentId ? { reply_to_comment_id: replyToCommentId } : {}),
    },
    {
      body,
      ...(replyToCommentId ? { reply_to_comment_id: replyToCommentId } : {}),
    },
    images,
  );
}

export function acceptAgentTask(
  client: ApiClient,
  taskId: string,
  comment: string | null = null,
): Promise<{ task: AgentTaskView }> {
  return client.post<{ task: AgentTaskView }>(`/tasks/${encodeURIComponent(taskId)}/accept`, {
    ...(comment ? { comment } : {}),
  });
}

export function requestAgentTaskChanges(
  client: ApiClient,
  taskId: string,
  feedback: string,
  images: readonly File[] = [],
): Promise<{ task: AgentTaskView }> {
  return postTaskMessage<{ task: AgentTaskView }>(
    client,
    `/tasks/${encodeURIComponent(taskId)}/request-changes`,
    { feedback },
    { feedback },
    images,
  );
}

export function continueAgentTask(
  client: ApiClient,
  taskId: string,
  note: string | null = null,
  images: readonly File[] = [],
): Promise<{ task: AgentTaskView }> {
  return postTaskMessage<{ task: AgentTaskView }>(
    client,
    `/tasks/${encodeURIComponent(taskId)}/continue`,
    { ...(note ? { note } : {}) },
    { note: note ?? '' },
    images,
  );
}

export function answerAgentTaskQuestion(
  client: ApiClient,
  taskId: string,
  questionId: string,
  answer: string,
  images: readonly File[] = [],
): Promise<{ task: AgentTaskView }> {
  return postTaskMessage<{ task: AgentTaskView }>(
    client,
    `/tasks/${encodeURIComponent(taskId)}/questions/${encodeURIComponent(questionId)}/answer`,
    { answer },
    { answer },
    images,
  );
}
