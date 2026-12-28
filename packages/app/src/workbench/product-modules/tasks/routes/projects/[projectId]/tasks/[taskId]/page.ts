import { error } from '@sveltejs/kit';
import {
  getAgentTask,
  getAgentTaskThread,
  listTaskRunners,
  listTaskWatchEvents,
  listTaskWatches,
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
    watchesResult,
    watchEventsResult,
  ] = await Promise.all([
    getAgentTask(client, taskId).catch(() => null),
    listAgentTaskMessages(client, taskId, { limit: 500 }).catch(() => ({ messages: [] })),
    listAgentTaskRuns(client, taskId).catch(() => ({ runs: [] })),
    getAgentTaskThread(client, taskId).catch(() => ({ comments: [], questions: [] })),
    listTaskRunners(client).catch(() => ({ runners: [] })),
    listTaskWatches(client, taskId).catch(() => ({ watches: [] })),
    listTaskWatchEvents(client, taskId, { limit: 8 }).catch(() => ({ events: [] })),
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
    initialWatches: watchesResult.watches,
    initialWatchEvents: watchEventsResult.events,
  };
}) satisfies Load<Record<string, string>>;
