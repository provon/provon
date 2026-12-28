import { describe, expect, it } from 'vitest';
import {
  PendingAskQuestions,
  askToolAnswerReason,
  buildAskQuestionRequest,
  buildCapturedQuestionBody,
  callIdFromToolResultEvent,
  isAskUserQuestionTool,
  isFailedToolResult,
  questionEntriesFromToolInput,
} from './questions.js';

describe('ask-user tool detection', () => {
  it('recognizes host question tool names regardless of separators and case', () => {
    expect(isAskUserQuestionTool('AskUserQuestion')).toBe(true);
    expect(isAskUserQuestionTool('ask_user_question')).toBe(true);
    expect(isAskUserQuestionTool('request_user_input')).toBe(true);
    expect(isAskUserQuestionTool('ask_user')).toBe(true);
    expect(isAskUserQuestionTool('question')).toBe(false);
    expect(isAskUserQuestionTool('Bash')).toBe(false);
    expect(isAskUserQuestionTool(undefined)).toBe(false);
  });
});

describe('ask request body', () => {
  it('addresses the dsh session and call id in the origin ref', () => {
    const request = buildAskQuestionRequest({
      sessionId: 's_1',
      callId: 'c_1',
      cwd: '/repo',
      toolArguments: { questions: [{ question: 'Which package manager?' }] },
    });
    expect(request).toEqual({
      prompt: { questions: [{ question: 'Which package manager?' }] },
      originRef: { agent: 'dsh', session_id: 's_1', tool_use_id: 'c_1', cwd: '/repo' },
      context: 'Working directory: /repo',
    });
  });

  it('omits the workspace context when cwd is unknown', () => {
    const request = buildAskQuestionRequest({
      sessionId: 's_1',
      callId: 'c_1',
      toolArguments: 'Plain question?',
    });
    expect(request).toEqual({
      prompt: 'Plain question?',
      originRef: { agent: 'dsh', session_id: 's_1', tool_use_id: 'c_1' },
    });
    expect(request.context).toBeUndefined();
  });
});

describe('question extraction', () => {
  it('reads question ids and texts from structured and plain tool input', () => {
    expect(
      questionEntriesFromToolInput({
        questions: [
          { id: 'pm', header: 'Package manager', question: 'Which package manager?' },
          { text: 'Which CI?' },
        ],
      }),
    ).toEqual([{ id: 'pm', text: 'Which package manager?' }, { text: 'Which CI?' }]);
    expect(questionEntriesFromToolInput({ question: 'Which database?' })).toEqual([
      { text: 'Which database?' },
    ]);
    expect(questionEntriesFromToolInput('Plain question?')).toEqual([{ text: 'Plain question?' }]);
  });
});

describe('captured answer body', () => {
  it('builds the ledger body for a single-question host ask', () => {
    const body = buildCapturedQuestionBody({
      sessionId: 's_1',
      callId: 'c_1',
      cwd: '/repo',
      toolInput: { question: 'Which package manager?', options: ['pnpm', 'npm'] },
      response: {
        message: {
          toolCallId: 'c_1',
          content: [
            {
              type: 'text',
              text: 'User has answered your questions: "Which package manager?"="pnpm".',
            },
          ],
        },
      },
    });
    expect(body).toEqual({
      external_key: 'ask:dsh:s_1:c_1',
      prompt: { question: 'Which package manager?', options: ['pnpm', 'npm'] },
      origin: 'ask_tool',
      origin_ref: { agent: 'dsh', session_id: 's_1', tool_use_id: 'c_1', cwd: '/repo' },
      answer: { text: 'pnpm' },
    });
  });

  it('builds per-item answers for a multi-question ask', () => {
    const body = buildCapturedQuestionBody({
      sessionId: 's_1',
      callId: 'c_2',
      toolInput: { questions: [{ question: 'Which package manager?' }, { question: 'Which CI?' }] },
      response: {
        answers: [
          { question: 'Which package manager?', answer: 'pnpm' },
          { question: 'Which CI?', answer: 'GitHub Actions' },
        ],
      },
    });
    expect(body?.answer).toEqual({
      items: [
        { index: 0, selected: [], text: 'pnpm' },
        { index: 1, selected: [], text: 'GitHub Actions' },
      ],
    });
  });

  it('returns null when the answer cannot be mapped', () => {
    expect(
      buildCapturedQuestionBody({
        sessionId: 's_1',
        callId: 'c_3',
        toolInput: { questions: [{ question: 'One?' }, { question: 'Two?' }] },
        response: 'only one answer',
      }),
    ).toBeNull();
    expect(
      buildCapturedQuestionBody({
        sessionId: '',
        callId: 'c_4',
        toolInput: 'Which?',
        response: 'pnpm',
      }),
    ).toBeNull();
  });

  it('derives call ids and failure flags from tool/result events', () => {
    expect(callIdFromToolResultEvent({ message: { toolCallId: 'c_1' } })).toBe('c_1');
    expect(callIdFromToolResultEvent({ message: { source: { callId: 'c_2' } } })).toBe('c_2');
    expect(isFailedToolResult({ message: { isError: true } })).toBe(true);
    expect(isFailedToolResult({ error: { code: 'denied' } })).toBe(true);
    expect(isFailedToolResult({ message: { toolCallId: 'c_1', content: 'pnpm' } })).toBe(false);
  });
});

describe('pending ask questions', () => {
  it('remembers, takes, forgets and bounds pending asks', () => {
    const pending = new PendingAskQuestions();
    pending.remember({ sessionId: 's', callId: 'c1', toolName: 'ask', toolArguments: {} });
    expect(pending.take('s', 'c1')).toMatchObject({ callId: 'c1' });
    expect(pending.take('s', 'c1')).toBeUndefined();

    pending.remember({ sessionId: 's', callId: 'c2', toolName: 'ask', toolArguments: {} });
    pending.forget('s', 'c2');
    expect(pending.take('s', 'c2')).toBeUndefined();

    for (let index = 0; index < 120; index += 1) {
      pending.remember({
        sessionId: 's',
        callId: `c${index}`,
        toolName: 'ask',
        toolArguments: {},
      });
    }
    expect(pending.take('s', 'c0')).toBeUndefined();
    expect(pending.take('s', 'c119')).toBeDefined();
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

describe('DeepSeek Harness ask_user_question contract', () => {
  const toolInput = {
    questions: [
      {
        id: 'cleanup',
        header: 'Confirm',
        question: 'Proceed with the destructive cleanup?',
        multi_select: false,
        options: [{ label: 'Yes, delete them (Recommended)' }, { label: 'No, keep them' }],
      },
    ],
  };
  const resultWith = (payload: unknown) => ({
    message: {
      toolCallId: 'c_dsh',
      content: [{ type: 'text', text: JSON.stringify(payload) }],
    },
  });

  it('recognizes ask_user_question as the built-in DSH tool', () => {
    expect(isAskUserQuestionTool('ask_user_question')).toBe(true);
  });

  it('maps id-keyed answers and custom text onto the asked question', () => {
    const body = buildCapturedQuestionBody({
      sessionId: 's_1',
      callId: 'c_dsh',
      toolInput,
      response: resultWith({ answers: [{ id: 'cleanup', selected: ['Yes, delete them'] }] }),
    });
    expect(body).toMatchObject({
      external_key: 'ask:dsh:s_1:c_dsh',
      answer: { text: 'Yes, delete them' },
    });

    const custom = buildCapturedQuestionBody({
      sessionId: 's_1',
      callId: 'c_dsh',
      toolInput,
      response: resultWith({
        answers: [{ id: 'cleanup', selected: ['No, keep them'], custom: 'keep the config folder' }],
      }),
    });
    expect(custom?.answer).toEqual({ text: 'No, keep them — keep the config folder' });
  });

  it('maps multi-question id answers and ignores skipped items', () => {
    const multi = {
      questions: [
        {
          id: 'checks',
          question: 'Which checks should run before merging?',
          multi_select: true,
          options: [{ label: 'Unit tests (Recommended)' }, { label: 'Full e2e suite' }],
        },
        {
          id: 'owner',
          question: 'Who should merge?',
          options: [{ label: 'Maintainer' }],
        },
      ],
    };
    const body = buildCapturedQuestionBody({
      sessionId: 's_2',
      callId: 'c_multi',
      toolInput: multi,
      response: resultWith({
        answers: [
          { id: 'checks', selected: ['Unit tests', 'Full e2e suite', 'Type check'] },
          { id: 'owner', selected: ['Maintainer'] },
        ],
      }),
    });
    expect(body?.answer).toEqual({
      items: [
        { index: 0, selected: [], text: 'Unit tests, Full e2e suite, Type check' },
        { index: 1, selected: [], text: 'Maintainer' },
      ],
    });

    const skipped = buildCapturedQuestionBody({
      sessionId: 's_2',
      callId: 'c_multi',
      toolInput: multi,
      response: resultWith({
        answers: [
          { id: 'checks', selected: [] },
          { id: 'owner', selected: ['Maintainer'] },
        ],
      }),
    });
    expect(skipped).toBeNull();
  });

  it('does not capture a timed-mode pending result', () => {
    const pending = buildCapturedQuestionBody({
      sessionId: 's_3',
      callId: 'c_pending',
      toolInput,
      response: resultWith({ pending: true, callId: 'pending-1', message: 'wait' }),
    });
    expect(pending).toBeNull();
  });
});
