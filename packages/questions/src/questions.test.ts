import { describe, expect, it } from 'vitest';
import {
  applyQuestionAnswered,
  applyQuestionWithdrawn,
  askToolExternalKey,
  createQuestion,
  taskQuestionExternalKey,
  type QuestionPrompt,
} from './questions.js';

const prompt: QuestionPrompt = {
  items: [{ text: 'Which package manager?', options: [{ label: 'pnpm' }], multi_select: false }],
};

function openQuestion() {
  return createQuestion({
    id: 'qnqu1',
    projectId: 'project_1',
    origin: 'task',
    originRef: { task_id: 'attk1', task_question_id: 'atqu1', run_id: 'atrn1' },
    externalKey: taskQuestionExternalKey('atqu1'),
    prompt,
    context: 'Update the build pipeline.',
    askedByType: 'runner',
    askedById: 'atrt1',
    askedAt: 100,
    escalationReason: 'no_evidence',
    escalationDetail: null,
  });
}

describe('question transitions', () => {
  it('creates an open question with bounded context', () => {
    const question = openQuestion();
    expect(question.status).toBe('open');
    expect(question.escalation_reason).toBe('no_evidence');
    expect(question.external_key).toBe('task:atqu1');
    expect(question.answer).toBeNull();
  });

  it('records an auto answer and clears escalation state', () => {
    const answered = applyQuestionAnswered(openQuestion(), {
      answer: {
        items: [{ index: 0, selected: ['pnpm'], text: null }],
        text: 'pnpm',
      },
      mode: 'auto',
      evidence: [{ kind: 'memory', ref: 'mmem1', excerpt: 'Always use pnpm.' }],
      confidence: 0.9,
      answeredByType: 'provon',
      answeredById: 'answers',
      now: 200,
    });
    expect(answered.status).toBe('answered');
    expect(answered.answer_mode).toBe('auto');
    expect(answered.escalation_reason).toBeNull();
    expect(answered.answered_at).toBe(200);
    expect(answered.updated_at).toBe(200);
  });

  it('withdraws an open question idempotently', () => {
    const withdrawn = applyQuestionWithdrawn(openQuestion(), 300);
    expect(withdrawn.status).toBe('withdrawn');
    expect(applyQuestionWithdrawn(withdrawn, 400)).toBe(withdrawn);
  });

  it('builds stable external keys for host and task asks', () => {
    expect(askToolExternalKey({ source: 'Claude', sessionId: 's1', toolUseId: 't1' })).toBe(
      'ask:claude:s1:t1',
    );
    expect(askToolExternalKey({ source: 'claude', sessionId: 's1', toolUseId: null })).toBeNull();
    expect(taskQuestionExternalKey('atqu1')).toBe('task:atqu1');
  });
});
