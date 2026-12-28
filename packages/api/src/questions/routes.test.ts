import { describe, expect, it } from 'vitest';
import type { AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import {
  applyQuestionAnswered,
  applyQuestionWithdrawn,
  type Question,
  type QuestionListFilter,
  type QuestionStore,
  type RecordQuestionAnswerInput,
} from '@provon/questions/questions';
import { createQuestionRoutes } from './routes.js';
import { QuestionService } from './question-service.js';
import type { QuestionMemorySource } from './memory-question-source.js';
import type { QuestionModel } from './question-model.js';

const PROJECT = 'project_1';
const BASE = `/v1/projects/${PROJECT}`;

class MemoryQuestionStore implements QuestionStore {
  questions = new Map<string, Question>();

  async insertQuestion(question: Question): Promise<Question> {
    this.questions.set(`${question.project_id}:${question.id}`, question);
    return question;
  }
  async getQuestion(projectId: string, questionId: string): Promise<Question | null> {
    return this.questions.get(`${projectId}:${questionId}`) ?? null;
  }
  async getQuestionByExternalKey(projectId: string, externalKey: string): Promise<Question | null> {
    for (const question of this.questions.values()) {
      if (question.project_id === projectId && question.external_key === externalKey) {
        return question;
      }
    }
    return null;
  }
  async listQuestions(projectId: string, filter: QuestionListFilter = {}): Promise<Question[]> {
    return [...this.questions.values()]
      .filter((question) => question.project_id === projectId)
      .filter((question) => !filter.status || question.status === filter.status)
      .slice(0, filter.limit ?? 50);
  }
  async recordAnswer(input: RecordQuestionAnswerInput): Promise<Question | null> {
    const existing = await this.getQuestion(input.projectId, input.questionId);
    if (!existing || existing.status === 'withdrawn') return null;
    const next = applyQuestionAnswered(existing, input);
    this.questions.set(`${input.projectId}:${input.questionId}`, next);
    return next;
  }
  async withdrawQuestion(
    projectId: string,
    questionId: string,
    now: number,
  ): Promise<Question | null> {
    const existing = await this.getQuestion(projectId, questionId);
    if (!existing) return null;
    const next = applyQuestionWithdrawn(existing, now);
    this.questions.set(`${projectId}:${questionId}`, next);
    return next;
  }
}

function apiKeyContext(capabilities: readonly string[]): RequestContext {
  return {
    organizationId: 'org_1',
    projectId: PROJECT,
    actor: {
      type: 'api_key',
      apiKeyId: 'key_1',
      apiKeyCapabilities: capabilities,
      apiKeyScope: { type: 'project', orgId: 'org_1', projectId: PROJECT },
      accessState: 'active',
    },
  };
}

function userContext(role: 'OWNER' | 'MEMBER' | 'VIEWER' = 'OWNER'): RequestContext {
  return {
    organizationId: 'org_1',
    projectId: PROJECT,
    actor: {
      type: 'user',
      userId: 'user_1',
      workspace: {
        canCreateOrganizations: true,
        organizations: [{ id: 'org_1', role, projects: [{ id: PROJECT, role }] }],
      },
    },
  };
}

function authResolver(context: () => RequestContext): AuthResolver {
  return {
    async resolve() {
      return context();
    },
  };
}

function createApp(
  context: () => RequestContext = () =>
    apiKeyContext(['guard:invoke', 'tasks:read', 'tasks:write']),
) {
  const store = new MemoryQuestionStore();
  const remembered: string[] = [];
  const memory: QuestionMemorySource = {
    recall: async () => [
      {
        kind: 'memory',
        ref: 'mmem_1',
        excerpt: 'Always use pnpm for this repository.',
        label: 'project_convention',
        confidence: 0.9,
      },
    ],
    rememberAnswer: async ({ answer }) => {
      remembered.push(answer.text);
    },
  };
  const model: QuestionModel = {
    propose: async () =>
      JSON.stringify({
        answerable: true,
        confidence: 0.92,
        answers: [{ index: 0, selected: ['pnpm'], text: null }],
        reason: 'Project convention.',
        escalation_reason: null,
      }),
  };
  const service = new QuestionService({
    store,
    memory,
    model,
    now: () => 2_000,
    newQuestionId: () => `qnqu_${store.questions.size + 1}`,
  });
  return {
    app: createQuestionRoutes({ authResolver: authResolver(context), service }),
    store,
    remembered,
  };
}

function json(value: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(value),
  };
}

const askBody = {
  prompt: {
    questions: [
      {
        question: 'Which package manager does this project use?',
        options: [{ label: 'pnpm' }, { label: 'npm' }],
      },
    ],
  },
  origin: 'ask_tool',
  origin_ref: { agent: 'claude', session_id: 's_1', tool_use_id: 't_1' },
  context: 'Setting up CI.',
};

describe('question routes', () => {
  it('requires guard:invoke for API-key asks', async () => {
    const { app } = createApp(() => apiKeyContext(['tasks:read']));
    const response = await app.request(`${BASE}/questions/ask`, json(askBody));
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'FORBIDDEN' } });
  });

  it('requires project write access for session-user asks and captured answers', async () => {
    const { app } = createApp(() => userContext('VIEWER'));
    const ask = await app.request(`${BASE}/questions/ask`, json(askBody));
    expect(ask.status).toBe(403);
    const captured = await app.request(
      `${BASE}/questions/captured`,
      json({
        external_key: 'ask:claude:s_9:t_9',
        prompt: askBody.prompt,
        origin: 'ask_tool',
        origin_ref: { agent: 'claude', session_id: 's_9', tool_use_id: 't_9' },
        answer: { text: 'npm' },
      }),
    );
    expect(captured.status).toBe(403);
  });

  it('answers an ask from evidence and derives the external key from the host ref', async () => {
    const { app } = createApp();
    const response = await app.request(`${BASE}/questions/ask`, json(askBody));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { question: Question; outcome: string };
    expect(body.outcome).toBe('answered');
    expect(body.question).toMatchObject({
      origin: 'ask_tool',
      external_key: 'ask:claude:s_1:t_1',
      status: 'answered',
      answer_mode: 'auto',
    });
    expect(body.question.answer?.text).toBe('pnpm');

    const listed = await app.request(`${BASE}/questions?status=answered`, { method: 'GET' });
    expect(listed.status).toBe(200);
    await expect(listed.json()).resolves.toMatchObject({
      questions: [expect.objectContaining({ id: body.question.id })],
    });
  });

  it('rejects malformed prompts and list filters', async () => {
    const { app } = createApp();
    const badAsk = await app.request(`${BASE}/questions/ask`, json({ prompt: '' }));
    expect(badAsk.status).toBe(400);
    await expect(badAsk.json()).resolves.toMatchObject({
      error: { code: 'INVALID_QUESTION_PROMPT' },
    });
    const badList = await app.request(`${BASE}/questions?status=unknown`, { method: 'GET' });
    expect(badList.status).toBe(400);
  });

  it('lets a session user answer or override a question and records memory', async () => {
    const { app, remembered } = createApp(() => userContext());
    const asked = (await (await app.request(`${BASE}/questions/ask`, json(askBody))).json()) as {
      question: Question;
    };

    const answered = await app.request(
      `${BASE}/questions/${asked.question.id}/answer`,
      json({ answer: 'npm' }),
    );
    expect(answered.status).toBe(200);
    const body = (await answered.json()) as { question: Question };
    expect(body.question).toMatchObject({
      status: 'answered',
      answer_mode: 'human',
      answered_by_type: 'user',
      answered_by_id: 'user_1',
    });
    expect(body.question.answer?.text).toBe('npm');
    expect(remembered).toEqual(['npm']);

    const detail = await app.request(`${BASE}/questions/${asked.question.id}`);
    expect(detail.status).toBe(200);
    await expect(detail.json()).resolves.toMatchObject({
      question: { id: asked.question.id, answer_mode: 'human' },
    });

    const missing = await app.request(`${BASE}/questions/missing/answer`, json({ answer: 'npm' }));
    expect(missing.status).toBe(404);
  });

  it('records a captured human answer by external key, creating the ask when unknown', async () => {
    const { app, remembered } = createApp();
    const response = await app.request(
      `${BASE}/questions/captured`,
      json({
        external_key: 'ask:claude:s_2:t_2',
        prompt: askBody.prompt,
        origin: 'ask_tool',
        origin_ref: { agent: 'claude', session_id: 's_2', tool_use_id: 't_2' },
        answer: { text: 'npm' },
      }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { question: Question };
    expect(body.question).toMatchObject({
      external_key: 'ask:claude:s_2:t_2',
      status: 'answered',
      answer_mode: 'human',
    });
    expect(remembered).toEqual(['npm']);

    const noKey = await app.request(`${BASE}/questions/captured`, json({ answer: 'npm' }));
    expect(noKey.status).toBe(400);
  });
});
