import { Hono } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import { actorApiKeyId, actorUserId, type RequestContext } from '@provon/auth/request-context';
import {
  isResponse,
  requireApiKeyCapabilityOrProjectPermission,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { jsonErrorResponse } from '../http/hono/responses.js';
import { readJsonObject } from '../http/request/payload.js';
import {
  parseAnswerQuestionBody,
  parseAskQuestionBody,
  parseCapturedAnswerBody,
  parseQuestionListQuery,
} from './inputs.js';
import { QuestionError, QuestionService, type QuestionActor } from './question-service.js';

export interface QuestionRoutesOptions {
  authResolver?: AuthResolver;
  service: QuestionService;
}

type AccessMode = 'read' | 'write' | 'ask';

/**
 * Project-scoped routes for questions an agent asks its team.
 *
 * The Workbench reviews the question ledger and answers or overrides with a
 * session or an API key carrying `tasks:read` / `tasks:write`; agent hooks and
 * SDKs record asks and captured human answers with `guard:invoke`. A session
 * user recording an ask or a captured answer needs project write access: a
 * captured answer becomes a durable project memory and updates task questions.
 */
export function createQuestionRoutes(options: QuestionRoutesOptions): Hono {
  const app = new Hono();
  const authResolver = options.authResolver ?? defaultAuthResolver();
  const service = options.service;

  app.get('/v1/projects/:projectId/questions', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'read');
    if (isResponse(access)) return access;
    const query = parseQuestionListQuery(new URL(c.req.url));
    if (isResponse(query)) return query;
    return respond(async () => {
      const questions = await service.list(access.projectId, {
        ...(query.status ? { status: query.status } : {}),
        ...(query.origin ? { origin: query.origin } : {}),
        ...(query.externalKey ? { externalKey: query.externalKey } : {}),
        limit: query.limit,
      });
      return c.json({ questions });
    });
  });

  app.post('/v1/projects/:projectId/questions/ask', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'ask');
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const input = parseAskQuestionBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const actor = actorFrom(access);
      const result = await service.ask({
        projectId: access.projectId,
        origin: input.origin,
        originRef: input.originRef,
        externalKey: input.externalKey,
        prompt: input.prompt,
        context: input.context,
        askedByType: actor.type,
        askedById: actor.id,
      });
      return c.json({ question: result.question, outcome: result.outcome });
    });
  });

  app.post('/v1/projects/:projectId/questions/captured', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'ask');
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const input = parseCapturedAnswerBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const question = await service.answerCaptured({
        projectId: access.projectId,
        externalKey: input.externalKey,
        prompt: input.prompt,
        context: input.context,
        origin: input.origin,
        originRef: input.originRef,
        actor: actorFrom(access),
        answer: input.answer,
      });
      return c.json({ question });
    });
  });

  app.get('/v1/projects/:projectId/questions/:questionId', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'read');
    if (isResponse(access)) return access;
    return respond(async () => {
      const question = await service.get(access.projectId, c.req.param('questionId'));
      return c.json({ question });
    });
  });

  app.post('/v1/projects/:projectId/questions/:questionId/answer', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'write');
    if (isResponse(access)) return access;
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const input = parseAnswerQuestionBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const question = await service.answerByHuman({
        projectId: access.projectId,
        questionId: c.req.param('questionId'),
        actor: actorFrom(access),
        answer: input,
      });
      return c.json({ question });
    });
  });

  app.post('/v1/projects/:projectId/questions/:questionId/withdraw', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'), 'write');
    if (isResponse(access)) return access;
    return respond(async () => {
      const question = await service.withdraw(access.projectId, c.req.param('questionId'));
      return c.json({ question });
    });
  });

  return app;
}

function actorFrom(access: RequestContext): QuestionActor {
  return {
    type: access.actor.type,
    id: actorUserId(access.actor) ?? actorApiKeyId(access.actor) ?? '',
  };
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
        : requireApiKeyCapabilityOrProjectPermission(context, 'guard:invoke', 'project:data:write');
  return denied ?? context;
}

async function respond(action: () => Promise<Response>): Promise<Response> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof QuestionError) {
      return jsonErrorResponse(error.status, error.code, error.message);
    }
    throw error;
  }
}
