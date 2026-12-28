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
import type {
  TaskWatch,
  TaskWatchEventRecord,
  TaskWatchKind,
  TaskWatchProvider,
} from '@provon/tasks/task-watch';
import type { ApiClient } from './client';
import type { TaskBlockerNotice } from '@provon/checks/task-blocker';

export function listTaskBlockers(client: ApiClient): Promise<{ tasks: TaskBlockerNotice[] }> {
  return client.get('/task-blockers');
}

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
): Promise<{ task: AgentTaskView }> {
  return client.post<{ task: AgentTaskView }>('/tasks', input);
}

export function cancelAgentTask(
  client: ApiClient,
  taskId: string,
): Promise<{ task: AgentTaskView }> {
  return client.post<{ task: AgentTaskView }>(`/tasks/${encodeURIComponent(taskId)}/cancel`);
}

export function addAgentTaskComment(
  client: ApiClient,
  taskId: string,
  body: string,
): Promise<{ comment: AgentTaskComment; task: AgentTaskView }> {
  return client.post<{ comment: AgentTaskComment; task: AgentTaskView }>(
    `/tasks/${encodeURIComponent(taskId)}/comments`,
    { body },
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
): Promise<{ task: AgentTaskView }> {
  return client.post<{ task: AgentTaskView }>(
    `/tasks/${encodeURIComponent(taskId)}/request-changes`,
    {
      feedback,
    },
  );
}

export function continueAgentTask(
  client: ApiClient,
  taskId: string,
  note: string | null = null,
): Promise<{ task: AgentTaskView }> {
  return client.post<{ task: AgentTaskView }>(`/tasks/${encodeURIComponent(taskId)}/continue`, {
    ...(note ? { note } : {}),
  });
}

export function answerAgentTaskQuestion(
  client: ApiClient,
  taskId: string,
  questionId: string,
  answer: string,
): Promise<{ task: AgentTaskView }> {
  return client.post<{ task: AgentTaskView }>(
    `/tasks/${encodeURIComponent(taskId)}/questions/${encodeURIComponent(questionId)}/answer`,
    { answer },
  );
}

export function listTaskWatches(
  client: ApiClient,
  taskId: string,
): Promise<{ watches: TaskWatch[] }> {
  return client.get<{ watches: TaskWatch[] }>(`/tasks/${encodeURIComponent(taskId)}/watches`);
}

export function createTaskWatch(
  client: ApiClient,
  taskId: string,
  input: {
    provider: TaskWatchProvider;
    kind: TaskWatchKind;
    repo: string;
    number: number;
  },
): Promise<{ watch: TaskWatch }> {
  return client.post<{ watch: TaskWatch }>(`/tasks/${encodeURIComponent(taskId)}/watches`, input);
}

export function stopTaskWatch(
  client: ApiClient,
  taskId: string,
  watchId: string,
): Promise<{ watch: TaskWatch }> {
  return client.post<{ watch: TaskWatch }>(
    `/tasks/${encodeURIComponent(taskId)}/watches/${encodeURIComponent(watchId)}/stop`,
  );
}

export function resumeTaskWatch(
  client: ApiClient,
  taskId: string,
  watchId: string,
): Promise<{ watch: TaskWatch }> {
  return client.post<{ watch: TaskWatch }>(
    `/tasks/${encodeURIComponent(taskId)}/watches/${encodeURIComponent(watchId)}/resume`,
  );
}

export function listTaskWatchEvents(
  client: ApiClient,
  taskId: string,
  options: { limit?: number } = {},
): Promise<{ events: TaskWatchEventRecord[] }> {
  return client.get<{ events: TaskWatchEventRecord[] }>(
    `/tasks/${encodeURIComponent(taskId)}/watch-events`,
    {
      ...(options.limit !== undefined ? { limit: options.limit } : {}),
    },
  );
}
