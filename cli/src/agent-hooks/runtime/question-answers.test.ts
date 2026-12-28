import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedTraceTarget } from './identity.js';
import {
  askToolAnswerReason,
  buildCapturedAnswerBody,
  extractAskToolAnswerPairs,
  isAskUserQuestionTool,
  questionTextsFromToolInput,
  requestAskToolAnswer,
} from './question-answers.js';

describe('ask-user tool detection', () => {
  it('recognizes host question tools regardless of separators and case', () => {
    expect(isAskUserQuestionTool('AskUserQuestion')).toBe(true);
    expect(isAskUserQuestionTool('request_user_input')).toBe(true);
    expect(isAskUserQuestionTool('ask_user_question')).toBe(true);
    expect(isAskUserQuestionTool('AskUserQuestionTool')).toBe(false);
    expect(isAskUserQuestionTool('Bash')).toBe(false);
    expect(isAskUserQuestionTool(undefined)).toBe(false);
  });
});

describe('question extraction', () => {
  it('reads question texts from the Claude and Codex tool inputs', () => {
    expect(
      questionTextsFromToolInput({
        questions: [
          { header: 'Package manager', question: 'Which package manager?', options: [] },
          { question: 'Which CI?', options: [] },
        ],
      }),
    ).toEqual(['Which package manager?', 'Which CI?']);
    expect(questionTextsFromToolInput({ question: 'Which database?' })).toEqual([
      'Which database?',
    ]);
    expect(questionTextsFromToolInput('Plain question?')).toEqual(['Plain question?']);
  });

  it('extracts answers from the Claude text form', () => {
    const pairs = extractAskToolAnswerPairs({
      content: [
        {
          type: 'text',
          text: 'User has answered your questions: "Which package manager?"="pnpm". You can now continue with the user\'s answers in mind.',
        },
      ],
    });
    expect(pairs.get('Which package manager?')).toBe('pnpm');
  });

  it('extracts answers from structured answer maps and lists', () => {
    expect(
      extractAskToolAnswerPairs({ answers: { 'Which database?': 'Postgres' } }).get(
        'Which database?',
      ),
    ).toBe('Postgres');
    const list = extractAskToolAnswerPairs({
      answers: [{ question: 'Which CI?', answer: 'GitHub Actions' }],
    });
    expect(list.get('Which CI?')).toBe('GitHub Actions');
  });
});

describe('captured human answers', () => {
  it('builds the ledger body for a single-question host ask', () => {
    const body = buildCapturedAnswerBody({
      source: 'Claude',
      toolInput: {
        questions: [{ header: 'Package manager', question: 'Which package manager?', options: [] }],
      },
      response: {
        content: [
          {
            type: 'text',
            text: 'User has answered your questions: "Which package manager?"="pnpm".',
          },
        ],
      },
      sessionId: 's_1',
      toolUseId: 't_1',
      cwd: '/repo',
    });
    expect(body).toEqual({
      external_key: 'ask:claude:s_1:t_1',
      prompt: {
        questions: [{ header: 'Package manager', question: 'Which package manager?', options: [] }],
      },
      origin: 'ask_tool',
      origin_ref: { agent: 'claude', session_id: 's_1', tool_use_id: 't_1', cwd: '/repo' },
      answer: { text: 'pnpm' },
    });
  });

  it('builds per-item answers for a multi-question host ask', () => {
    const body = buildCapturedAnswerBody({
      source: 'claude',
      toolInput: {
        questions: [{ question: 'Which package manager?' }, { question: 'Which CI?' }],
      },
      response: {
        answers: [
          { question: 'Which package manager?', answer: 'pnpm' },
          { question: 'Which CI?', answer: 'GitHub Actions' },
        ],
      },
      sessionId: 's_1',
      toolUseId: 't_2',
    });
    expect(body?.answer).toEqual({
      items: [
        { index: 0, selected: [], text: 'pnpm' },
        { index: 1, selected: [], text: 'GitHub Actions' },
      ],
    });
  });

  it('returns null without a tool-use identity or a mappable answer', () => {
    expect(
      buildCapturedAnswerBody({
        source: 'claude',
        toolInput: { questions: [{ question: 'Which package manager?' }] },
        response: 'pnpm',
        sessionId: 's_1',
      }),
    ).toBeNull();
    expect(
      buildCapturedAnswerBody({
        source: 'claude',
        toolInput: { questions: [{ question: 'One?' }, { question: 'Two?' }] },
        response: 'only one answer',
        sessionId: 's_1',
        toolUseId: 't_3',
      }),
    ).toBeNull();
  });

  it('falls back to the response text for a single-question ask', () => {
    const body = buildCapturedAnswerBody({
      source: 'codex',
      toolInput: { question: 'Which database?' },
      response: { output: 'Postgres' },
      sessionId: 's_2',
      toolUseId: 't_4',
    });
    expect(body?.answer).toEqual({ text: 'Postgres' });
    expect(body?.external_key).toBe('ask:codex:s_2:t_4');
  });

  it('does not capture empty structured answers as a person answer', () => {
    expect(
      buildCapturedAnswerBody({
        source: 'codex',
        toolInput: { questions: [{ question: 'What is the wifi password?' }] },
        response: { output: '{"answers":{}}' },
        sessionId: 's_2',
        toolUseId: 't_5',
      }),
    ).toBeNull();
    expect(
      buildCapturedAnswerBody({
        source: 'codex',
        toolInput: { questions: [{ question: 'What is the wifi password?' }] },
        response: JSON.stringify({ answers: {} }),
        sessionId: 's_2',
        toolUseId: 't_6',
      }),
    ).toBeNull();
  });
});

describe('answer reason', () => {
  it('tells the model to continue with the team answer', () => {
    const reason = askToolAnswerReason('pnpm');
    expect(reason).toContain('answered by Provon from project rules and memories');
    expect(reason).toContain('pnpm');
    expect(reason).toContain('do not ask the user the same question again');
  });
});

describe('multi-target question ask', () => {
  afterEach(() => vi.unstubAllGlobals());

  const target = (projectId: string): ResolvedTraceTarget => ({
    projectId,
    apiUrl: 'https://api.example.test',
    otelUrl: 'https://otel.example.test/v1',
    guardFailMode: 'open',
  });

  const ask = {
    source: 'claude',
    toolName: 'AskUserQuestion',
    arguments: { question: 'Which package manager?' },
    sessionId: 's_1',
    toolUseId: 't_1',
  };

  it('asks every target and answers when the ledgers agree', async () => {
    const requested: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      requested.push(String(url));
      const body = String(url).includes('/projects/p1/')
        ? { outcome: 'answered', question: { answer: { text: 'pnpm' } } }
        : { outcome: 'open', question: { answer: null } };
      return new Response(JSON.stringify(body), { status: 200 });
    });
    const result = await requestAskToolAnswer([target('p1'), target('p2')], ask);
    expect(result).toEqual({ answered: true, answerText: 'pnpm' });
    expect(requested).toHaveLength(2);
  });

  it('leaves the question to the person when targets disagree', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      const answer = String(url).includes('/projects/p1/') ? 'pnpm' : 'npm';
      return new Response(
        JSON.stringify({ outcome: 'answered', question: { answer: { text: answer } } }),
        { status: 200 },
      );
    });
    const result = await requestAskToolAnswer([target('p1'), target('p2')], ask);
    expect(result).toEqual({ answered: false, answerText: null });
  });
});
