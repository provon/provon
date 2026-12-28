import { describe, expect, it } from 'vitest';
import {
  applyQuestionAnswered,
  applyQuestionWithdrawn,
  createQuestion,
  type Question,
  type QuestionEvidence,
  type QuestionStore,
  type QuestionListFilter,
  type RecordQuestionAnswerInput,
} from '@provon/questions/questions';
import {
  PROVON_QUESTION_ANSWERER,
  QuestionError,
  QuestionService,
  type QuestionActor,
} from './question-service.js';
import type { QuestionMemorySource } from './memory-question-source.js';
import type { QuestionModel } from './question-model.js';

const PROJECT = 'project_1';
const USER: QuestionActor = { type: 'user', id: 'user_1' };

interface FakeQuestionHistoryEntry {
  mode: 'auto' | 'human';
  superseded: boolean;
}

class MemoryQuestionStore implements QuestionStore {
  questions = new Map<string, Question>();
  history = new Map<string, FakeQuestionHistoryEntry[]>();

  private key(projectId: string, id: string) {
    return `${projectId}:${id}`;
  }

  async insertQuestion(question: Question): Promise<Question> {
    this.questions.set(this.key(question.project_id, question.id), question);
    return question;
  }

  async getQuestion(projectId: string, questionId: string): Promise<Question | null> {
    return this.questions.get(this.key(projectId, questionId)) ?? null;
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
    const rows = [...this.questions.values()]
      .filter((question) => question.project_id === projectId)
      .filter((question) => !filter.status || question.status === filter.status)
      .filter((question) => !filter.origin || question.origin === filter.origin)
      .sort((left, right) => right.asked_at - left.asked_at || right.id.localeCompare(left.id));
    return rows.slice(0, filter.limit ?? 50);
  }

  async recordAnswer(input: RecordQuestionAnswerInput): Promise<Question | null> {
    const existing = await this.getQuestion(input.projectId, input.questionId);
    if (!existing || existing.status === 'withdrawn') return null;
    const next = applyQuestionAnswered(existing, input);
    this.questions.set(this.key(input.projectId, input.questionId), next);
    const history = (this.history.get(this.key(input.projectId, input.questionId)) ?? []).map(
      (entry) => ({ ...entry, superseded: true }),
    );
    history.push({ mode: input.mode, superseded: false });
    this.history.set(this.key(input.projectId, input.questionId), history);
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
    this.questions.set(this.key(projectId, questionId), next);
    return next;
  }
}

const PNPM_EVIDENCE: QuestionEvidence[] = [
  {
    kind: 'memory',
    ref: 'mmem_1',
    excerpt: 'Always use pnpm for this repository.',
    label: 'project_convention',
    confidence: 0.9,
  },
];

function pnpmPrompt() {
  return {
    items: [
      {
        text: 'Which package manager does this project use?',
        options: [{ label: 'pnpm' }, { label: 'npm' }],
        multi_select: false,
      },
    ],
  };
}

function createHarness(
  options: {
    evidence?: QuestionEvidence[];
    /** `undefined` uses a default answering model; `null` wires no model at all. */
    model?: QuestionModel | null;
    memory?: Partial<QuestionMemorySource>;
  } = {},
) {
  const store = new MemoryQuestionStore();
  const recalled: string[] = [];
  const remembered: { question: Question; answer: string }[] = [];
  const memory: QuestionMemorySource = {
    recall: async (_projectId, query) => {
      recalled.push(query);
      return options.memory?.recall
        ? options.memory.recall(_projectId, query)
        : (options.evidence ?? []);
    },
    rememberAnswer: async (input) => {
      if (options.memory?.rememberAnswer) await options.memory.rememberAnswer(input);
      remembered.push({ question: input.question, answer: input.answer.text });
    },
  };
  const modelCalls: Parameters<QuestionModel['propose']>[0][] = [];
  const model: QuestionModel | undefined =
    options.model === undefined
      ? {
          async propose(input) {
            modelCalls.push(input);
            return JSON.stringify({
              answerable: true,
              confidence: 0.92,
              answers: [{ index: 0, selected: ['pnpm'], text: null }],
              reason: 'The project convention names pnpm.',
              escalation_reason: null,
            });
          },
        }
      : options.model === null
        ? undefined
        : {
            propose: async (input) => {
              modelCalls.push(input);
              return options.model!.propose(input);
            },
          };
  let idCounter = 0;
  const service = new QuestionService({
    store,
    memory,
    ...(model ? { model } : {}),
    now: () => 1_000,
    newQuestionId: () => `qnqu_${++idCounter}`,
  });
  return { store, service, memory, modelCalls, recalled, remembered };
}

function askInput(overrides: Partial<Parameters<QuestionService['ask']>[0]> = {}) {
  return {
    projectId: PROJECT,
    origin: 'api' as const,
    originRef: {},
    externalKey: null,
    prompt: pnpmPrompt(),
    context: 'Setting up CI.',
    askedByType: 'api_key',
    askedById: 'key_1',
    ...overrides,
  };
}

describe('QuestionService.ask', () => {
  it('answers from evidence and records the basis without writing memory', async () => {
    const harness = createHarness({ evidence: PNPM_EVIDENCE });
    const result = await harness.service.ask(askInput());

    expect(result.outcome).toBe('answered');
    expect(result.question).toMatchObject({
      status: 'answered',
      answer_mode: 'auto',
      answer_confidence: 0.92,
      answered_by_type: PROVON_QUESTION_ANSWERER.type,
      answered_by_id: PROVON_QUESTION_ANSWERER.id,
      escalation_reason: null,
    });
    expect(result.question.answer?.text).toBe('pnpm');
    expect(result.question.answer_evidence).toEqual(PNPM_EVIDENCE);
    expect(harness.modelCalls).toHaveLength(1);
    expect(harness.modelCalls[0]!.evidence).toEqual(PNPM_EVIDENCE);
    expect(harness.remembered).toHaveLength(0);
  });

  it('leaves the question open with no_evidence and does not call the model', async () => {
    const harness = createHarness({ evidence: [] });
    const result = await harness.service.ask(askInput());

    expect(result.outcome).toBe('open');
    expect(result.question.status).toBe('open');
    expect(result.question.escalation_reason).toBe('no_evidence');
    expect(harness.modelCalls).toHaveLength(0);
  });

  it('escalates conflicting evidence with the model detail', async () => {
    const harness = createHarness({
      evidence: PNPM_EVIDENCE,
      model: {
        propose: async () =>
          JSON.stringify({
            answerable: false,
            confidence: 0.3,
            answers: [],
            reason: 'Two conventions disagree.',
            escalation_reason: 'conflicting_evidence',
          }),
      },
    });
    const result = await harness.service.ask(askInput());
    expect(result.outcome).toBe('open');
    expect(result.question).toMatchObject({
      escalation_reason: 'conflicting_evidence',
      escalation_detail: 'Two conventions disagree.',
    });
  });

  it('escalates an unoffered option and low confidence', async () => {
    const unoffered = createHarness({
      evidence: PNPM_EVIDENCE,
      model: {
        propose: async () =>
          JSON.stringify({
            answerable: true,
            confidence: 0.95,
            answers: [{ index: 0, selected: ['yarn'], text: null }],
            reason: null,
            escalation_reason: null,
          }),
      },
    });
    const invalid = await unoffered.service.ask(askInput());
    expect(invalid.question.escalation_reason).toBe('invalid_answer');

    const lowConfidence = createHarness({
      evidence: PNPM_EVIDENCE,
      model: {
        propose: async () =>
          JSON.stringify({
            answerable: true,
            confidence: 0.4,
            answers: [{ index: 0, selected: ['pnpm'], text: null }],
            reason: null,
            escalation_reason: null,
          }),
      },
    });
    const low = await lowConfidence.service.ask(askInput());
    expect(low.question.escalation_reason).toBe('low_confidence');
  });

  it('escalates when the model is missing, unavailable or unreadable', async () => {
    const noModel = createHarness({ evidence: PNPM_EVIDENCE, model: null });
    const unavailable = await noModel.service.ask(askInput());
    expect(unavailable.question.escalation_reason).toBe('model_unavailable');

    const harness = createHarness({
      evidence: PNPM_EVIDENCE,
      model: {
        propose: async () => {
          throw new Error('gateway down');
        },
      },
    });
    const failed = await harness.service.ask(askInput());
    expect(failed.question).toMatchObject({
      escalation_reason: 'model_unavailable',
      escalation_detail: 'gateway down',
    });

    const unreadable = createHarness({
      evidence: PNPM_EVIDENCE,
      model: { propose: async () => 'not json' },
    });
    const invalid = await unreadable.service.ask(askInput());
    expect(invalid.question.escalation_reason).toBe('invalid_answer');
  });

  it('returns the existing record for a repeated external key without re-running the model', async () => {
    const harness = createHarness({ evidence: PNPM_EVIDENCE });
    const first = await harness.service.ask(askInput({ externalKey: 'task:atqu_1' }));
    const second = await harness.service.ask(askInput({ externalKey: 'task:atqu_1' }));

    expect(second.question.id).toBe(first.question.id);
    expect(second.outcome).toBe('answered');
    expect(harness.modelCalls).toHaveLength(1);
    expect(await harness.service.list(PROJECT)).toHaveLength(1);
  });

  it('returns the row that won a concurrent insert for the same external key', async () => {
    const harness = createHarness({ evidence: PNPM_EVIDENCE });
    const existing = applyQuestionAnswered(
      createQuestion({
        id: 'qnqu_existing',
        projectId: PROJECT,
        origin: 'task',
        originRef: {},
        externalKey: 'task:atqu_race',
        prompt: pnpmPrompt(),
        context: null,
        askedByType: 'runner',
        askedById: 'atrt_1',
        askedAt: 10,
        escalationReason: 'no_evidence',
        escalationDetail: null,
      }),
      {
        answer: { items: [{ index: 0, selected: ['npm'], text: null }], text: 'npm' },
        mode: 'human',
        evidence: [],
        confidence: null,
        answeredByType: 'user',
        answeredById: 'user_1',
        now: 20,
      },
    );
    // Simulate a concurrent ask inserting between the external-key lookup and ours.
    let raced = false;
    const insert = harness.store.insertQuestion.bind(harness.store);
    harness.store.insertQuestion = async (question) => {
      if (raced) return insert(question);
      raced = true;
      return existing;
    };
    const result = await harness.service.ask(askInput({ externalKey: 'task:atqu_race' }));
    expect(result.question).toEqual(existing);
    expect(result.outcome).toBe('answered');
    expect(harness.store.history.get(`${PROJECT}:qnqu_existing`)).toBeUndefined();
  });
});

describe('QuestionService human answers', () => {
  it('records a human answer, writes it back to memory, and lets it override an auto answer', async () => {
    const harness = createHarness({ evidence: PNPM_EVIDENCE });
    const asked = await harness.service.ask(askInput());
    expect(asked.outcome).toBe('answered');

    const answered = await harness.service.answerByHuman({
      projectId: PROJECT,
      questionId: asked.question.id,
      actor: USER,
      answer: { text: 'npm' },
    });
    expect(answered).toMatchObject({
      status: 'answered',
      answer_mode: 'human',
      answered_by_type: 'user',
      answered_by_id: 'user_1',
    });
    expect(answered.answer?.text).toBe('npm');
    expect(harness.remembered).toHaveLength(1);
    expect(harness.remembered[0]?.answer).toBe('npm');
    const history = harness.store.history.get(`${PROJECT}:${asked.question.id}`) ?? [];
    expect(history.map((entry) => [entry.mode, entry.superseded])).toEqual([
      ['auto', true],
      ['human', false],
    ]);
  });

  it('rejects an invalid answer and a missing question', async () => {
    const harness = createHarness({ evidence: PNPM_EVIDENCE });
    const asked = await harness.service.ask(askInput());

    await expect(
      harness.service.answerByHuman({
        projectId: PROJECT,
        questionId: asked.question.id,
        actor: USER,
        answer: { text: 'x'.repeat(5_000) },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_QUESTION_ANSWER', status: 400 });
    await expect(
      harness.service.answerByHuman({
        projectId: PROJECT,
        questionId: 'missing',
        actor: USER,
        answer: { text: 'pnpm' },
      }),
    ).rejects.toBeInstanceOf(QuestionError);
  });

  it('still records the human answer when memory write-back fails', async () => {
    const harness = createHarness({
      evidence: PNPM_EVIDENCE,
      memory: {
        rememberAnswer: async () => {
          throw new Error('memory store down');
        },
      },
    });
    const asked = await harness.service.ask(askInput());
    const answered = await harness.service.answerByHuman({
      projectId: PROJECT,
      questionId: asked.question.id,
      actor: USER,
      answer: { text: 'pnpm' },
    });
    expect(answered.answer_mode).toBe('human');
  });

  it('creates the question when a captured answer arrives for an unknown key', async () => {
    const harness = createHarness({ evidence: PNPM_EVIDENCE });
    const answered = await harness.service.answerCaptured({
      projectId: PROJECT,
      externalKey: 'ask:claude:s_1:t_1',
      prompt: pnpmPrompt(),
      context: null,
      origin: 'ask_tool',
      originRef: { session_id: 's_1', tool_use_id: 't_1', agent: 'claude' },
      actor: USER,
      answer: { text: 'npm' },
    });
    expect(answered).toMatchObject({
      external_key: 'ask:claude:s_1:t_1',
      status: 'answered',
      answer_mode: 'human',
    });
    expect(harness.remembered).toHaveLength(1);
  });
});

describe('QuestionService precedent evidence', () => {
  async function seedAnsweredQuestion(
    store: MemoryQuestionStore,
    input: { id: string; mode: 'human' | 'auto'; text: string; answer: string; askedAt: number },
  ) {
    await store.insertQuestion({
      ...createQuestion({
        id: input.id,
        projectId: PROJECT,
        origin: 'task',
        originRef: {},
        externalKey: null,
        prompt: {
          items: [
            {
              text: input.text,
              options: [{ label: input.answer }],
              multi_select: false,
            },
          ],
        },
        context: null,
        askedByType: 'runner',
        askedById: 'runner_1',
        askedAt: input.askedAt,
        escalationReason: null,
        escalationDetail: null,
      }),
    });
    await store.recordAnswer({
      projectId: PROJECT,
      questionId: input.id,
      answer: { items: [{ index: 0, selected: [input.answer], text: null }], text: input.answer },
      mode: input.mode,
      evidence: [],
      confidence: input.mode === 'auto' ? 0.9 : null,
      answeredByType: input.mode === 'human' ? 'user' : 'provon',
      answeredById: input.mode === 'human' ? 'user_1' : 'questions',
      now: input.askedAt + 1,
    });
  }

  it('supplies earlier human answers as evidence but never reuses automatic answers', async () => {
    const harness = createHarness({ evidence: [] });
    await seedAnsweredQuestion(harness.store, {
      id: 'qnqu_human',
      mode: 'human',
      text: 'Which package manager does this project use for installs?',
      answer: 'pnpm',
      askedAt: 100,
    });
    await seedAnsweredQuestion(harness.store, {
      id: 'qnqu_auto',
      mode: 'auto',
      text: 'Which package manager does this project use for scripts?',
      answer: 'npm',
      askedAt: 200,
    });
    // Evidence comes only from the precedent lookup, not from memory recall.
    const result = await harness.service.ask(askInput());
    expect(result.outcome).toBe('answered');
    const evidence = harness.modelCalls[0]!.evidence;
    expect(evidence.map((entry) => entry.kind)).toEqual(['precedent']);
    expect(evidence[0]?.ref).toBe('qnqu_human');
  });
});
