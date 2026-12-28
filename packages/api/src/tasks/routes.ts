import { Hono } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import { actorApiKeyId, actorUserId, type RequestContext } from '@provon/auth/request-context';
import { membershipRoleAtLeast } from '@provon/auth/access/roles';
import {
  isAgentTaskClosed,
  isAgentTaskTerminalRunStatus,
  type AgentTaskStore,
  type AgentTaskView,
} from '@provon/tasks/tasks';
import {
  isResponse,
  requireApiKeyCapabilityOrProjectPermission,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { jsonErrorResponse } from '../http/hono/responses.js';
import { readJsonObject } from '../http/request/payload.js';
import { projectRoleForActor } from '../session/actor-access.js';
import {
  parseAcceptTaskBody,
  parseAnswerQuestionBody,
  parseAskQuestionBody,
  parseClaimRunsBody,
  parseCommentBody,
  parseCompleteRunBody,
  parseContinueTaskBody,
  parseCreateAgentTaskBody,
  parseCreateTaskWatchBody,
  parseFailRunBody,
  parseMessagesQuery,
  parseRegisterRunnerBody,
  parseReportMessagesBody,
  parseRequestChangesBody,
  parseTaskListQuery,
  parseTaskSourceFoldersBody,
  parseTaskWatchEventBody,
  parseWatchEventsQuery,
} from './inputs.js';
import { TaskError, TaskService, type TaskActor } from './task-service.js';
import type { TaskQuestionResponder } from './question-responder.js';

export interface TaskRoutesOptions {
  authResolver?: AuthResolver;
  store: AgentTaskStore;
  /** Prebuilt service for shared wiring; defaults to one over `store`. */
  service?: TaskService;
  /** Optional question-answering bridge; without it every question waits for a person. */
  questionResponder?: TaskQuestionResponder;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

type AccessMode = 'read' | 'write' | 'run';

const EVENT_STREAM_POLL_MS = 1_000;
const EVENT_STREAM_SNAPSHOT_LIMIT = 500;

/**
 * Project-scoped routes for task work items and their runs.
 *
 * The Workbench and API clients create tasks, follow the team thread, answer
 * questions, and accept or request changes with a session or an API key
 * carrying `tasks:read` / `tasks:write`; a runner registers, heartbeats,
 * claims runs, and reports with an API key carrying `tasks:run`.
 */
export function createTaskRoutes(options: TaskRoutesOptions): Hono {
  const app = new Hono();
  const authResolver = options.authResolver ?? defaultAuthResolver();
  const service =
    options.service ??
    new TaskService({
      store: options.store,
      ...(options.questionResponder ? { questionResponder: options.questionResponder } : {}),
      ...(options.now ? { now: options.now } : {}),
      ...(options.sleep ? { sleep: options.sleep } : {}),
    });
  const sleep = options.sleep ?? sleepFor;

  app.get('/v1/projects/:projectId/runners', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'read');
    if (isResponse(access)) return access;
    return respond(async () => {
      const runners = await service.listRunners(access.projectId);
      return c.json({ runners });
    });
  });

  app.post('/v1/projects/:projectId/runners/register', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'run');
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const input = parseRegisterRunnerBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const runner = await service.registerRunner({
        projectId: access.projectId,
        deviceId: input.deviceId,
        deviceName: input.deviceName,
        agent: input.agent,
        agentVersion: input.agentVersion,
        capabilities: input.capabilities,
      });
      return c.json({ runner });
    });
  });

  app.post('/v1/projects/:projectId/runners/:runnerId/heartbeat', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'run');
    if (isResponse(access)) return access;
    return respond(async () => {
      const result = await service.heartbeatRunner(access.projectId, c.req.param('runnerId'));
      return c.json({
        runner: result.runner,
        cancel_run_ids: result.cancelRunIds,
        next_heartbeat_ms: result.nextHeartbeatMs,
      });
    });
  });

  app.post('/v1/projects/:projectId/runners/:runnerId/deregister', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'run');
    if (isResponse(access)) return access;
    return respond(async () => {
      await service.deregisterRunner(access.projectId, c.req.param('runnerId'));
      return c.json({ ok: true });
    });
  });

  app.post('/v1/projects/:projectId/runners/:runnerId/runs/claim', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'run');
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw, { allowEmpty: true });
    if (isResponse(body)) return body;
    const input = parseClaimRunsBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const claimed = await service.claimRuns(
        {
          projectId: access.projectId,
          runnerId: c.req.param('runnerId'),
          maxRuns: input.maxRuns,
          waitMs: input.waitMs,
          sinceWakeSeq: input.sinceWakeSeq,
          heldRunIds: input.heldRunIds,
        },
        c.req.raw.signal,
      );
      return c.json({ runs: claimed.runs, wake_seq: claimed.wakeSeq });
    });
  });

  app.post('/v1/projects/:projectId/runners/:runnerId/runs/:runId/start', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'run');
    if (isResponse(access)) return access;
    return respond(async () => {
      const run = await service.startRun(
        access.projectId,
        c.req.param('runnerId'),
        c.req.param('runId'),
      );
      return c.json({ run });
    });
  });

  app.post('/v1/projects/:projectId/runners/:runnerId/runs/:runId/messages', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'run');
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const messages = parseReportMessagesBody(body);
    if (isResponse(messages)) return messages;
    return respond(async () => {
      const accepted = await service.reportMessages({
        projectId: access.projectId,
        runnerId: c.req.param('runnerId'),
        runId: c.req.param('runId'),
        messages,
      });
      return c.json({ accepted });
    });
  });

  app.post('/v1/projects/:projectId/runners/:runnerId/runs/:runId/complete', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'run');
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw, { allowEmpty: true });
    if (isResponse(body)) return body;
    const result = parseCompleteRunBody(body);
    if (isResponse(result)) return result;
    return respond(async () => {
      const run = await service.completeRun(
        access.projectId,
        c.req.param('runnerId'),
        c.req.param('runId'),
        result,
      );
      return c.json({ run });
    });
  });

  app.post('/v1/projects/:projectId/runners/:runnerId/runs/:runId/fail', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'run');
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw, { allowEmpty: true });
    if (isResponse(body)) return body;
    const input = parseFailRunBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const run = await service.failRun(
        access.projectId,
        c.req.param('runnerId'),
        c.req.param('runId'),
        input.failureReason,
        input.errorMessage,
        input.checkpoint,
      );
      return c.json({ run });
    });
  });

  app.post('/v1/projects/:projectId/runners/:runnerId/runs/:runId/question', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'run');
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const input = parseAskQuestionBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const result = await service.askRunQuestion(
        access.projectId,
        c.req.param('runnerId'),
        c.req.param('runId'),
        input.text,
        input.result,
      );
      return c.json({ run: result.run, question: result.question });
    });
  });

  app.post('/v1/projects/:projectId/runners/:runnerId/runs/:runId/cancel-ack', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'run');
    if (isResponse(access)) return access;
    return respond(async () => {
      const run = await service.cancelRunAck(
        access.projectId,
        c.req.param('runnerId'),
        c.req.param('runId'),
      );
      return c.json({ run });
    });
  });

  app.get('/v1/projects/:projectId/source-folders', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'read');
    if (isResponse(access)) return access;
    return c.json({
      bindings: await service.listTaskSourceFolders(access.projectId),
      can_configure: canConfigureTaskSourceFolders(access),
    });
  });

  app.put('/v1/projects/:projectId/source-folders', async (c) => {
    const access = await resolveRequestContext(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(access)) return access;
    if (!canConfigureTaskSourceFolders(access)) {
      return jsonErrorResponse(403, 'FORBIDDEN', 'Only project admins can set project folders.');
    }
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const input = parseTaskSourceFoldersBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const binding = await service.setTaskSourceFolders(
        access.projectId,
        input.deviceId,
        input.folders,
      );
      return c.json({ binding });
    });
  });

  app.post('/v1/projects/:projectId/tasks', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'write');
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const input = parseCreateAgentTaskBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const actor = actorFrom(access);
      const task = await service.createTask({
        projectId: access.projectId,
        runnerId: input.runnerId,
        actorType: actor.type,
        actorId: actor.id,
        prompt: input.prompt,
        model: input.model,
        reasoningEffort: input.reasoningEffort,
        contextRefs: input.contextRefs,
      });
      return c.json({ task }, 201);
    });
  });

  app.get('/v1/projects/:projectId/tasks', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'read');
    if (isResponse(access)) return access;
    const query = parseTaskListQuery(new URL(c.req.url));
    if (isResponse(query)) return query;
    return respond(async () => {
      const tasks = await service.listTasks(access.projectId, query);
      return c.json({ tasks });
    });
  });

  app.get('/v1/projects/:projectId/task-blockers', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'read');
    if (isResponse(access)) return access;
    const userId = actorUserId(access.actor);
    if (!userId)
      return jsonErrorResponse(
        403,
        'FORBIDDEN',
        'Only project members can read their blocked tasks.',
      );
    return respond(async () => {
      c.header('Cache-Control', 'no-store');
      return c.json({ tasks: await service.listTaskBlockers(access.projectId, userId) });
    });
  });

  app.get('/v1/projects/:projectId/tasks/:taskId', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'read');
    if (isResponse(access)) return access;
    return respond(async () => {
      const task = await service.getTask(access.projectId, c.req.param('taskId'));
      return c.json({ task });
    });
  });

  app.get('/v1/projects/:projectId/tasks/:taskId/runs', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'read');
    if (isResponse(access)) return access;
    return respond(async () => {
      const runs = await service.listRuns(access.projectId, c.req.param('taskId'));
      return c.json({ runs });
    });
  });

  app.get('/v1/projects/:projectId/tasks/:taskId/messages', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'read');
    if (isResponse(access)) return access;
    const query = parseMessagesQuery(new URL(c.req.url));
    if (isResponse(query)) return query;
    return respond(async () => {
      const messages = await service.listMessages(access.projectId, c.req.param('taskId'), query);
      return c.json({ messages });
    });
  });

  app.get('/v1/projects/:projectId/tasks/:taskId/thread', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'read');
    if (isResponse(access)) return access;
    return respond(async () => {
      const thread = await service.listThread(access.projectId, c.req.param('taskId'));
      return c.json(thread);
    });
  });

  app.post('/v1/projects/:projectId/tasks/:taskId/comments', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'write');
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const input = parseCommentBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const result = await service.addComment(
        access.projectId,
        c.req.param('taskId'),
        actorFrom(access),
        input.body,
      );
      return c.json({ comment: result.comment, task: result.task }, 201);
    });
  });

  app.post('/v1/projects/:projectId/tasks/:taskId/accept', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'write');
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw, { allowEmpty: true });
    if (isResponse(body)) return body;
    const input = parseAcceptTaskBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const task = await service.acceptTask(
        access.projectId,
        c.req.param('taskId'),
        actorFrom(access),
        input.comment,
      );
      return c.json({ task });
    });
  });

  app.post('/v1/projects/:projectId/tasks/:taskId/request-changes', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'write');
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const input = parseRequestChangesBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const task = await service.requestChanges(
        access.projectId,
        c.req.param('taskId'),
        actorFrom(access),
        input.feedback,
      );
      return c.json({ task });
    });
  });

  app.post('/v1/projects/:projectId/tasks/:taskId/continue', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'write');
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw, { allowEmpty: true });
    if (isResponse(body)) return body;
    const input = parseContinueTaskBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const task = await service.continueTask(
        access.projectId,
        c.req.param('taskId'),
        actorFrom(access),
        input.note,
      );
      return c.json({ task });
    });
  });

  app.post('/v1/projects/:projectId/tasks/:taskId/questions/:questionId/answer', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'write');
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const input = parseAnswerQuestionBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const task = await service.answerQuestion(
        access.projectId,
        c.req.param('taskId'),
        c.req.param('questionId'),
        actorFrom(access),
        input.answer,
      );
      return c.json({ task });
    });
  });

  app.post('/v1/projects/:projectId/tasks/:taskId/cancel', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'write');
    if (isResponse(access)) return access;
    return respond(async () => {
      const task = await service.cancelTask(access.projectId, c.req.param('taskId'));
      return c.json({ task });
    });
  });

  app.post('/v1/projects/:projectId/task-events', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'write');
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const input = parseTaskWatchEventBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const results = await service.ingestTaskWatchEvent({
        projectId: access.projectId,
        provider: input.provider,
        kind: input.kind,
        repo: input.repo,
        number: input.number,
        action: input.action,
        headSha: input.headSha,
        draft: input.draft,
        actor: input.actor,
        actorKind: input.actorKind,
        reviewBot: input.reviewBot,
        detail: input.detail,
        occurredAt: input.occurredAt,
      });
      return c.json({ results });
    });
  });

  app.get('/v1/projects/:projectId/tasks/:taskId/watches', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'read');
    if (isResponse(access)) return access;
    return respond(async () => {
      const watches = await service.listTaskWatches(access.projectId, c.req.param('taskId'));
      return c.json({ watches });
    });
  });

  app.post('/v1/projects/:projectId/tasks/:taskId/watches', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'write');
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const input = parseCreateTaskWatchBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const watch = await service.createTaskWatch({
        projectId: access.projectId,
        taskId: c.req.param('taskId'),
        provider: input.provider,
        kind: input.kind,
        repo: input.repo,
        number: input.number,
      });
      return c.json({ watch }, 201);
    });
  });

  app.post('/v1/projects/:projectId/tasks/:taskId/watches/:watchId/stop', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'write');
    if (isResponse(access)) return access;
    return respond(async () => {
      const watch = await service.stopTaskWatch(
        access.projectId,
        c.req.param('taskId'),
        c.req.param('watchId'),
      );
      return c.json({ watch });
    });
  });

  app.post('/v1/projects/:projectId/tasks/:taskId/watches/:watchId/resume', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'write');
    if (isResponse(access)) return access;
    return respond(async () => {
      const watch = await service.resumeTaskWatch(
        access.projectId,
        c.req.param('taskId'),
        c.req.param('watchId'),
      );
      return c.json({ watch });
    });
  });

  app.get('/v1/projects/:projectId/tasks/:taskId/watch-events', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'read');
    if (isResponse(access)) return access;
    const query = parseWatchEventsQuery(new URL(c.req.url));
    if (isResponse(query)) return query;
    return respond(async () => {
      const events = await service.listTaskWatchEvents(
        access.projectId,
        c.req.param('taskId'),
        query,
      );
      return c.json({ events });
    });
  });

  app.get('/v1/projects/:projectId/tasks/:taskId/events', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'read');
    if (isResponse(access)) return access;
    const projectId = access.projectId;
    const taskId = c.req.param('taskId');
    let initialTask: AgentTaskView;
    try {
      initialTask = await service.getTask(projectId, taskId);
    } catch (error) {
      const mapped = errorResponse(error);
      if (mapped) return mapped;
      throw error;
    }
    const abort = new AbortController();
    const requestSignal = c.req.raw.signal;
    const onAbort = () => abort.abort();
    if (requestSignal) requestSignal.addEventListener('abort', onAbort, { once: true });
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(target) {
        const send = (event: string, data: unknown) => {
          target.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        };
        try {
          let current = initialTask;
          let currentRunId = current.latest_run?.id ?? null;
          const snapshot = currentRunId
            ? await service.listMessages(projectId, taskId, {
                runId: currentRunId,
                afterSeq: 0,
                limit: EVENT_STREAM_SNAPSHOT_LIMIT,
              })
            : [];
          send('snapshot', { task: current, messages: snapshot });
          let lastSeq = snapshot.reduce((max, message) => Math.max(max, message.seq), 0);
          while (!taskStreamSettled(current) && !abort.signal.aborted) {
            await sleep(EVENT_STREAM_POLL_MS, abort.signal);
            if (abort.signal.aborted) break;
            const nextTask = await service.getTask(projectId, taskId);
            const nextRunId = nextTask.latest_run?.id ?? null;
            if (nextRunId !== currentRunId) {
              currentRunId = nextRunId;
              lastSeq = 0;
            }
            if (JSON.stringify(nextTask) !== JSON.stringify(current)) send('task', nextTask);
            if (currentRunId) {
              const messages = await service.listMessages(projectId, taskId, {
                runId: currentRunId,
                afterSeq: lastSeq,
                limit: EVENT_STREAM_SNAPSHOT_LIMIT,
              });
              for (const message of messages) {
                send('message', message);
                lastSeq = Math.max(lastSeq, message.seq);
              }
            }
            current = nextTask;
          }
          send('done', { task: current });
        } catch (error) {
          send('error', { message: error instanceof Error ? error.message : String(error) });
        } finally {
          if (requestSignal) requestSignal.removeEventListener('abort', onAbort);
          target.close();
        }
      },
      cancel() {
        abort.abort();
      },
    });
    return new Response(stream, {
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
      },
    });
  });

  return app;
}

function taskStreamSettled(task: AgentTaskView): boolean {
  if (isAgentTaskClosed(task.stage)) return true;
  return task.latest_run !== null && isAgentTaskTerminalRunStatus(task.latest_run.status);
}

function actorFrom(access: RequestContext): TaskActor {
  return {
    type: access.actor.type,
    id: actorUserId(access.actor) ?? actorApiKeyId(access.actor) ?? '',
  };
}

function canConfigureTaskSourceFolders(access: RequestContext): boolean {
  return (
    access.actor.type === 'user' &&
    membershipRoleAtLeast(projectRoleForActor(access, access.projectId), 'ADMIN')
  );
}

async function resolveAccess(
  authResolver: AuthResolver,
  request: Request,
  projectId: string,
  mode: AccessMode,
): Promise<RequestContext | Response> {
  const context = await resolveRequestContext(authResolver, request, projectId);
  if (isResponse(context)) return context;
  const denied =
    mode === 'read'
      ? requireApiKeyCapabilityOrProjectPermission(context, 'tasks:read', 'project:data:read')
      : mode === 'write'
        ? requireApiKeyCapabilityOrProjectPermission(context, 'tasks:write', 'project:data:write')
        : requireApiKeyCapabilityOrProjectPermission(context, 'tasks:run', 'project:data:write');
  return denied ?? context;
}

async function respond(action: () => Promise<Response>): Promise<Response> {
  try {
    return await action();
  } catch (error) {
    const mapped = errorResponse(error);
    if (mapped) return mapped;
    throw error;
  }
}

function errorResponse(error: unknown): Response | null {
  if (error instanceof TaskError) {
    return jsonErrorResponse(error.status, error.code, error.message);
  }
  return null;
}

function sleepFor(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
  });
}
