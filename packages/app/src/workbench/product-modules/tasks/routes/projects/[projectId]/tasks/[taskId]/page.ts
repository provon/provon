import { error } from '@sveltejs/kit';
import { getInboxEntry } from '$lib/api/inbox';
import { getProject } from '$lib/api/projects';
import {
  getAgentTask,
  getAgentTaskThread,
  listTaskRunners,
  listAgentTaskMessages,
  listAgentTaskRuns,
} from '$lib/api/tasks';
import { ApiClient } from '$lib/api/client';
import type { Load } from '@sveltejs/kit';

export const load = (async ({ parent, fetch, params }) => {
  const { projectId, projectSlug } = (await parent()) as {
    projectId: string;
    projectSlug: string;
  };
  const taskId = params.taskId ?? '';
  const client = new ApiClient({ fetch }).withProject(projectId);

  const [
    taskResult,
    messagesResult,
    runsResult,
    threadResult,
    runnersResult,
    projectResult,
    inboxResult,
  ] = await Promise.all([
    getAgentTask(client, taskId).catch(() => null),
    listAgentTaskMessages(client, taskId, { limit: 500 }).catch(() => ({ messages: [] })),
    listAgentTaskRuns(client, taskId).catch(() => ({ runs: [] })),
    getAgentTaskThread(client, taskId).catch(() => ({ comments: [], questions: [] })),
    listTaskRunners(client).catch(() => ({ runners: [] })),
    getProject(client).catch(() => null),
    getInboxEntry(client, taskId).catch(() => ({ entry: null })),
  ]);
  if (!taskResult) error(404, 'Task not found');

  return {
    projectId,
    projectSlug,
    initialTask: taskResult.task,
    initialMessages: messagesResult.messages,
    initialRuns: runsResult.runs,
    initialComments: threadResult.comments,
    initialQuestions: threadResult.questions,
    runners: runnersResult.runners,
    members: projectResult?.members ?? [],
    initialInboxEntry: inboxResult.entry,
    scrollMode: 'contained' as const,
    fullBleed: true as const,
  };
}) satisfies Load<Record<string, string>>;
