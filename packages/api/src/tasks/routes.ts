import { Hono } from 'hono';
import { AGENT_CATALOG } from '@provon/agent-catalog';
import { organizationSessionRoute } from '../session/organization-session-route.js';
import type { SessionRouteServices } from '../session/route-options.js';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import { actorApiKeyId, actorUserId, type RequestContext } from '@provon/auth/request-context';
import { membershipRoleAtLeast } from '@provon/auth/access/roles';
import {
  isAgentTaskClosed,
  type AgentTaskAttachment,
  type AgentTaskStore,
  type AgentTaskView,
} from '@provon/tasks/tasks';
import {
  isResponse,
  requireApiKeyCapability,
  requireApiKeyCapabilityOrProjectPermission,
  resolveOrganizationApiKey,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { jsonErrorResponse } from '../http/hono/responses.js';
import { readJsonObject } from '../http/request/payload.js';
import { projectRoleForActor } from '../session/actor-access.js';
import {
  parseAcceptTaskBody,
  parseAnswerQuestionRequest,
  parseAskQuestionBody,
  parseClaimRunsBody,
  parseCommentRequest,
  parseCompleteRunBody,
  parseContinueTaskRequest,
  parseCreateAgentTaskRequest,
  parseFailRunBody,
  parseMessagesQuery,
  parseQueuedFollowUpRequest,
  parseQueuedFollowUpUpdateRequest,
  parseRegisterRunnerBody,
  parseReportMessagesBody,
  parseRunnerAcceptanceBody,
  parseRunnerCheckResultBody,
  parseRunnerLaunchProfileBody,
  parseRequestChangesRequest,
  parseRunAttempt,
  parseTaskListQuery,
  parseTaskSourceFoldersBody,
} from './inputs.js';
import type { BlobBody, BlobStore } from '@provon/observability/blob-store';
import type { TraceDetailSubject } from '@provon/observability/conversation/detail-subject';
import { safeTaskImageContentType } from './task-images.js';
import { TaskError, TaskService, type TaskActor } from './task-service.js';
import type { TaskQuestionResponder } from './question-responder.js';
import type { ProjectApiKeyService } from '../api-keys/service.js';

export interface TaskRoutesOptions {
  sessionServices?: SessionRouteServices & { projectApiKeys?: ProjectApiKeyService };
  authResolver?: AuthResolver;
  store: AgentTaskStore;
  /** Blob storage for task image attachments; absent rejects uploads. */
  blobStore?: BlobStore;
  /** Prebuilt service for shared wiring; defaults to one over `store`. */
  service?: TaskService;
  /** Optional question-answering bridge; without it every question waits for a person. */
  questionResponder?: TaskQuestionResponder;
  /** Reads a run's telemetry Trajectory/Tree subject from attributed spans. */
  taskRunTraceReader?: (
    projectId: string,
    taskRunId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<TraceDetailSubject | null>;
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
      ...(options.blobStore ? { blobStore: options.blobStore } : {}),
      ...(options.questionResponder ? { questionResponder: options.questionResponder } : {}),
      ...(options.now ? { now: options.now } : {}),
      ...(options.sleep ? { sleep: options.sleep } : {}),
    });
  const sleep = options.sleep ?? sleepFor;

  app.get('/v1/organizations/:organizationId/agent-providers', (c) => {
    const organizationId = c.req.param('organizationId');
    return organizationSessionRoute(
      c,
      options.sessionServices,
      organizationId,
      'organization:read',
      async () => {
        const [disabledProviders, runners] = await Promise.all([
          options.store.listDisabledAgentProviders(organizationId),
          service.listRunners(organizationId),
        ]);
        return c.json({ disabledProviders, runners });
      },
    );
  });

  app.patch('/v1/organizations/:organizationId/agent-providers/:agent', (c) => {
    const organizationId = c.req.param('organizationId');
    return organizationSessionRoute(
      c,
      options.sessionServices,
      organizationId,
      'organization:update',
      async () => {
        const agent = c.req.param('agent');
        if (!AGENT_CATALOG.some((entry) => entry.id === agent && entry.launch)) {
          return jsonErrorResponse(
            404,
            'AGENT_PROVIDER_NOT_FOUND',
            'Task agent provider not found.',
          );
        }
        const body = await readJsonObject(c.req.raw);
        if (isResponse(body)) return body;
        if (typeof body.enabled !== 'boolean') {
          return jsonErrorResponse(400, 'INVALID_REQUEST', 'Expected a boolean enabled setting.');
        }
        await options.store.setAgentProviderEnabled(organizationId, agent, body.enabled);
        return c.body(null, 204);
      },
    );
  });

  app.patch('/v1/organizations/:organizationId/runners/:runnerId', (c) => {
    const organizationId = c.req.param('organizationId');
    return organizationSessionRoute(
      c,
      options.sessionServices,
      organizationId,
      'organization:update',
      async () => {
        const body = await readJsonObject(c.req.raw);
        if (isResponse(body)) return body;
        const input = parseRunnerAcceptanceBody(body);
        if (isResponse(input)) return input;
        return respond(async () => {
          const runner = await service.updateRunnerAcceptingTasks(
            organizationId,
            c.req.param('runnerId'),
            input.acceptingTasks,
          );
          return c.json({ runner });
        });
      },
    );
  });

  app.put('/v1/organizations/:organizationId/runners/:runnerId/launch-profile', (c) => {
    const organizationId = c.req.param('organizationId');
    return organizationSessionRoute(
      c,
      options.sessionServices,
      organizationId,
      'organization:update',
      async () => {
        const body = await readJsonObject(c.req.raw);
        if (isResponse(body)) return body;
        const profile = parseRunnerLaunchProfileBody(body);
        if (isResponse(profile)) return profile;
        return respond(async () => {
          const runner = await service.updateRunnerLaunchProfile(
            organizationId,
            c.req.param('runnerId'),
            profile,
          );
          return c.json({ runner });
        });
      },
    );
  });

  app.post('/v1/organizations/:organizationId/runners/:runnerId/checks', (c) => {
    const organizationId = c.req.param('organizationId');
    return organizationSessionRoute(
      c,
      options.sessionServices,
      organizationId,
      'organization:update',
      async () =>
        respond(async () => {
          const check = await service.requestRunnerCheck(organizationId, c.req.param('runnerId'));
          return c.json({ check }, 201);
        }),
    );
  });

  app.delete('/v1/organizations/:organizationId/agent-devices/:deviceId', (c) => {
    const organizationId = c.req.param('organizationId');
    return organizationSessionRoute(
      c,
      options.sessionServices,
      organizationId,
      'organization:update',
      async () => {
        const projectApiKeys = options.sessionServices?.projectApiKeys;
        if (!projectApiKeys) {
          return jsonErrorResponse(
            503,
            'DEVICE_DISCONNECT_UNAVAILABLE',
            'Device credential revocation is not configured.',
          );
        }
        return respond(async () => {
          const deviceId = c.req.param('deviceId');
          const { newlyDisconnected, runners } = await service.disconnectRunnersForDevice(
            organizationId,
            deviceId,
          );
          const revoked = await projectApiKeys.revokeAgentDevice(organizationId, deviceId, [
            ...new Set(
              runners
                .flatMap((runner) => [runner.credential_key_id, runner.agent_credential_key_id])
                .filter((id): id is string => id !== null && id.length > 0),
            ),
          ]);
          if (!revoked && newlyDisconnected.length === 0) {
            return jsonErrorResponse(
              404,
              'AGENT_DEVICE_NOT_FOUND',
              'Connected agent device not found.',
            );
          }
          return c.body(null, 204);
        });
      },
    );
  });

  app.get('/v1/projects/:projectId/runners', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'read');
    if (isResponse(access)) return access;
    return respond(async () => {
      const runners = await service.listRunnersForProject(access.projectId);
      return c.json({ runners });
    });
  });

  app.post('/v1/runners/register', async (c) => {
    const access = await resolveOrganizationRunnerAccess(authResolver, c.req.raw);
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const input = parseRegisterRunnerBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const runner = await service.registerRunner({
        organizationId: access.organizationId,
        deviceId: input.deviceId,
        deviceName: input.deviceName,
        agent: input.agent,
        agentVersion: input.agentVersion,
        capabilities: input.capabilities,
        credentialKeyId: access.actor.apiKeyId,
        agentCredentialKeyId: input.agentCredentialKeyId ?? access.actor.apiKeyId,
      });
      return c.json({ runner });
    });
  });

  app.post('/v1/runners/:runnerId/heartbeat', async (c) => {
    const access = await resolveOrganizationRunnerAccess(authResolver, c.req.raw);
    if (isResponse(access)) return access;
    return respond(async () => {
      const result = await service.heartbeatRunner(access.organizationId, c.req.param('runnerId'));
      return c.json({
        runner: result.runner,
        cancel_run_ids: result.cancelRunIds,
        check: result.check,
        next_heartbeat_ms: result.nextHeartbeatMs,
      });
    });
  });

  app.post('/v1/runners/:runnerId/checks/:checkId/result', async (c) => {
    const access = await resolveOrganizationRunnerAccess(authResolver, c.req.raw);
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const input = parseRunnerCheckResultBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const check = await service.finishRunnerCheck({
        organizationId: access.organizationId,
        runnerId: c.req.param('runnerId'),
        checkId: c.req.param('checkId'),
        result: input.result,
        error: input.error,
      });
      return c.json({ check });
    });
  });

  app.post('/v1/runners/:runnerId/deregister', async (c) => {
    const access = await resolveOrganizationRunnerAccess(authResolver, c.req.raw);
    if (isResponse(access)) return access;
    return respond(async () => {
      await service.deregisterRunner(access.organizationId, c.req.param('runnerId'));
      return c.json({ ok: true });
    });
  });

  app.post('/v1/runners/:runnerId/runs/claim', async (c) => {
    const access = await resolveOrganizationRunnerAccess(authResolver, c.req.raw);
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw, { allowEmpty: true });
    if (isResponse(body)) return body;
    const input = parseClaimRunsBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const claimed = await service.claimRuns(
        {
          organizationId: access.organizationId,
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
    const body = await readJsonObject(c.req.raw, { allowEmpty: true });
    if (isResponse(body)) return body;
    const attempt = parseRunAttempt(body);
    if (isResponse(attempt)) return attempt;
    return respond(async () => {
      const run = await service.startRun(
        access.projectId,
        c.req.param('runnerId'),
        c.req.param('runId'),
        attempt,
      );
      return c.json({ run });
    });
  });

  app.post('/v1/projects/:projectId/runners/:runnerId/runs/:runId/messages', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'run');
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const attempt = parseRunAttempt(body);
    if (isResponse(attempt)) return attempt;
    const messages = parseReportMessagesBody(body);
    if (isResponse(messages)) return messages;
    return respond(async () => {
      const accepted = await service.reportMessages({
        projectId: access.projectId,
        runnerId: c.req.param('runnerId'),
        runId: c.req.param('runId'),
        attempt,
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
    const attempt = parseRunAttempt(body);
    if (isResponse(attempt)) return attempt;
    const result = parseCompleteRunBody(body);
    if (isResponse(result)) return result;
    return respond(async () => {
      const run = await service.completeRun(
        access.projectId,
        c.req.param('runnerId'),
        c.req.param('runId'),
        attempt,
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
    const attempt = parseRunAttempt(body);
    if (isResponse(attempt)) return attempt;
    const input = parseFailRunBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const run = await service.failRun(
        access.projectId,
        c.req.param('runnerId'),
        c.req.param('runId'),
        attempt,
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
    const attempt = parseRunAttempt(body);
    if (isResponse(attempt)) return attempt;
    const input = parseAskQuestionBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const result = await service.askRunQuestion(
        access.projectId,
        c.req.param('runnerId'),
        c.req.param('runId'),
        attempt,
        input.text,
        input.result,
      );
      return c.json({ run: result.run, question: result.question });
    });
  });

  app.post('/v1/projects/:projectId/runners/:runnerId/runs/:runId/cancel-ack', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'run');
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw, { allowEmpty: true });
    if (isResponse(body)) return body;
    const attempt = parseRunAttempt(body);
    if (isResponse(attempt)) return attempt;
    const result = parseCompleteRunBody(body);
    if (isResponse(result)) return result;
    return respond(async () => {
      const run = await service.cancelRunAck(
        access.projectId,
        c.req.param('runnerId'),
        c.req.param('runId'),
        attempt,
        result,
      );
      return c.json({ run });
    });
  });

  app.get(
    '/v1/projects/:projectId/runners/:runnerId/runs/:runId/attachments/:attachmentId',
    async (c) => {
      const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'run');
      if (isResponse(access)) return access;
      return respond(async () => {
        const result = await service.getRunAttachment(
          access.projectId,
          c.req.param('runnerId'),
          c.req.param('runId'),
          c.req.param('attachmentId'),
        );
        return attachmentResponse(result);
      });
    },
  );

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
    const input = await parseCreateAgentTaskRequest(c.req.raw);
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
        images: input.images,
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
      const result = await service.listTasks(access.projectId, query);
      return c.json({ tasks: result.tasks, next_cursor: result.nextCursor });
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

  app.get('/v1/projects/:projectId/tasks/:taskId/runs/:runId/trace', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'read');
    if (isResponse(access)) return access;
    return respond(async () => {
      const run = await service.getRun(
        access.projectId,
        c.req.param('taskId'),
        c.req.param('runId'),
      );
      const subject = options.taskRunTraceReader
        ? await options.taskRunTraceReader(access.projectId, run.id, {
            signal: c.req.raw.signal,
          })
        : null;
      return c.json({ subject });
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

  app.get('/v1/projects/:projectId/tasks/:taskId/attachments/:attachmentId', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'read');
    if (isResponse(access)) return access;
    return respond(async () => {
      const result = await service.getTaskAttachment(
        access.projectId,
        c.req.param('taskId'),
        c.req.param('attachmentId'),
      );
      return attachmentResponse(result);
    });
  });

  app.post('/v1/projects/:projectId/tasks/:taskId/comments', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'write');
    if (isResponse(access)) return access;
    const input = await parseCommentRequest(c.req.raw);
    if (isResponse(input)) return input;
    return respond(async () => {
      const result = await service.addComment(
        access.projectId,
        c.req.param('taskId'),
        actorFrom(access),
        input.text,
        input.images,
        input.replyToCommentId,
      );
      return c.json({ comment: result.comment, task: result.task }, 201);
    });
  });

  app.post('/v1/projects/:projectId/tasks/:taskId/queued-follow-ups', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'write');
    if (isResponse(access)) return access;
    const input = await parseQueuedFollowUpRequest(c.req.raw);
    if (isResponse(input)) return input;
    return respond(async () => {
      const task = await service.queueFollowUp(
        access.projectId,
        c.req.param('taskId'),
        actorFrom(access),
        input.text,
        input.images,
        input.selection,
      );
      return c.json({ task }, 201);
    });
  });

  app.patch('/v1/projects/:projectId/tasks/:taskId/queued-follow-ups/:followUpId', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'write');
    if (isResponse(access)) return access;
    const input = await parseQueuedFollowUpUpdateRequest(c.req.raw);
    if (isResponse(input)) return input;
    return respond(async () => {
      const task = await service.updateQueuedFollowUp(
        access.projectId,
        c.req.param('taskId'),
        c.req.param('followUpId'),
        input.text,
      );
      return c.json({ task });
    });
  });

  app.delete('/v1/projects/:projectId/tasks/:taskId/queued-follow-ups/:followUpId', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'write');
    if (isResponse(access)) return access;
    return respond(async () => {
      const task = await service.removeQueuedFollowUp(
        access.projectId,
        c.req.param('taskId'),
        c.req.param('followUpId'),
      );
      return c.json({ task });
    });
  });

  app.post('/v1/projects/:projectId/tasks/:taskId/queued-follow-ups/:followUpId/run', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'write');
    if (isResponse(access)) return access;
    return respond(async () => {
      const task = await service.runQueuedFollowUpNow(
        access.projectId,
        c.req.param('taskId'),
        c.req.param('followUpId'),
      );
      return c.json({ task });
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
    const input = await parseRequestChangesRequest(c.req.raw);
    if (isResponse(input)) return input;
    return respond(async () => {
      const task = await service.requestChanges(
        access.projectId,
        c.req.param('taskId'),
        actorFrom(access),
        input.text,
        input.images,
        input.selection,
      );
      return c.json({ task });
    });
  });

  app.post('/v1/projects/:projectId/tasks/:taskId/continue', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'write');
    if (isResponse(access)) return access;
    const input = await parseContinueTaskRequest(c.req.raw);
    if (isResponse(input)) return input;
    return respond(async () => {
      const task = await service.continueTask(
        access.projectId,
        c.req.param('taskId'),
        actorFrom(access),
        input.text || null,
        input.images,
        input.selection,
      );
      return c.json({ task });
    });
  });

  app.post('/v1/projects/:projectId/tasks/:taskId/questions/:questionId/answer', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'write');
    if (isResponse(access)) return access;
    const input = await parseAnswerQuestionRequest(c.req.raw);
    if (isResponse(input)) return input;
    return respond(async () => {
      const task = await service.answerQuestion(
        access.projectId,
        c.req.param('taskId'),
        c.req.param('questionId'),
        actorFrom(access),
        input.text,
        input.images,
        { selection: input.selection },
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
          // Keep the stream open for the whole open task, not just the active
          // run: review/needs_input updates, queued follow-ups, and comments all
          // flow over the same connection until the task is closed.
          while (!isAgentTaskClosed(current.stage) && !abort.signal.aborted) {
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

function attachmentResponse(result: { attachment: AgentTaskAttachment; body: BlobBody }): Response {
  const body = typeof result.body === 'string' ? result.body : new Uint8Array(result.body);
  return new Response(body, {
    headers: {
      'content-type': safeTaskImageContentType(result.attachment.mime_type),
      'cache-control': 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
    },
  });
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

async function resolveOrganizationRunnerAccess(authResolver: AuthResolver, request: Request) {
  const context = await resolveOrganizationApiKey(authResolver, request);
  if (isResponse(context)) return context;
  if (context.actor.apiKeyScope?.type !== 'organization') {
    return jsonErrorResponse(
      403,
      'FORBIDDEN',
      'An organization-scoped API key is required for task runner requests',
    );
  }
  return requireApiKeyCapability(context, 'tasks:run') ?? context;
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
