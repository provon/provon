import { describe, expect, it, vi } from 'vitest';
import {
  ProvonHttpError,
  type GuardEvaluation,
  type GuardRequest,
  type ProvonClient,
} from './client.js';
import { resolveConfig, type Config } from './config.js';
import type { ConversationDelta } from './conversation-window.js';
import type { GuardHost, LastGuardDecision } from './guard.js';
import { ToolGuard } from './guard.js';
import type { GuardDecisionRecord } from './guard-record.js';
import type { ToolExecution } from './dsh-types.js';

const baseConfig: Config = {
  apiOrigin: 'https://api.provon.dev',
  apiKey: '',
  apiKeyEnv: 'PROVON_API_KEY',
  projectId: '',
  mode: 'protect',
  guardEnabled: true,
  traceEnabled: true,
  traceContent: 'full',
  guardFailMode: 'open',
  guardTimeoutMs: 3000,
  flushIntervalMs: 2000,
  spoolDir: '/tmp/provon-dsh-guard-test',
  workbenchUrl: '',
};

const denial: GuardEvaluation = {
  decision: 'deny',
  status: 'completed',
  mode: 'enforce',
  matched: true,
  wouldBlock: true,
  wouldAsk: false,
  assessment: null,
  rule: { pluginId: 'provon.guard.secret-leak', action: 'block' },
  reason: 'reads an SSH private key',
  cursor: null,
};

const sampleDelta: ConversationDelta = {
  entries: [
    {
      id: 'dsh:session-1:1',
      kind: 'user',
      source: 'root_user',
      text: 'Show me the deploy script.',
    },
  ],
  cursor: 'cursor-0',
  lastEntryId: 'dsh:session-1:1',
  retainedUserInstructions: [],
  isCompacted: false,
};

type AskQuestionMock = (input: {
  prompt: unknown;
  originRef: Record<string, string>;
  context?: string;
  signal?: AbortSignal;
}) => Promise<{
  outcome: 'answered' | 'open';
  questionId: string | null;
  answerText: string | null;
}>;

function makeHost(options: {
  evaluation?: GuardEvaluation;
  error?: unknown;
  client?: boolean;
  overrides?: Partial<Config>;
  sessionCwd?: string;
  conversationId?: string;
  delta?: ConversationDelta | null;
  askQuestion?: AskQuestionMock;
}) {
  const decisions: LastGuardDecision[] = [];
  const guards: Array<{ exec: ToolExecution; task: Promise<GuardDecisionRecord> }> = [];
  const requests: GuardRequest[] = [];
  const acknowledgeDelta = vi.fn();
  let invalidKey = false;
  const askQuestion = vi.fn<AskQuestionMock>(
    options.askQuestion ?? (async () => ({ outcome: 'open', questionId: null, answerText: null })),
  );
  const client =
    options.client === false
      ? null
      : ({
          evaluate: vi.fn(async (request: GuardRequest) => {
            requests.push(request);
            if (options.error) throw options.error;
            return options.evaluation ?? denial;
          }),
          askQuestion,
        } as unknown as ProvonClient);
  const host: GuardHost = {
    config: resolveConfig({ ...baseConfig, apiKey: 'key', ...options.overrides }, {}),
    logger: { info: () => undefined, warn: () => undefined },
    client,
    canSend: true,
    recordGuard: (exec, task) => {
      guards.push({ exec, task });
    },
    recordLastDecision: (decision) => decisions.push(decision),
    sessionCwd: () => options.sessionCwd,
    conversationIdFor: () => options.conversationId,
    deltaFor: () => (options.delta === undefined ? null : options.delta),
    acknowledgeDelta,
    markInvalidKey: () => {
      invalidKey = true;
    },
  };
  return {
    host,
    decisions,
    guards,
    requests,
    acknowledgeDelta,
    askQuestion,
    isInvalid: () => invalidKey,
  };
}

const exec: ToolExecution = {
  callId: 'call-1',
  name: 'Bash',
  arguments: { command: 'cat ~/.ssh/id_rsa' },
  agent: { id: 'session-1', session: { header: { cwd: '/workspace/project' } } },
};

const next = async () => ({ kind: 'allow' as const });

describe('ToolGuard', () => {
  it('never blocks in observe mode and records the decision on the tool call', async () => {
    const { host, decisions, guards } = makeHost({
      evaluation: denial,
      overrides: { mode: 'observe' },
    });
    const result = await new ToolGuard(host).handle(exec, next);

    expect(result).toEqual({ kind: 'allow' });
    expect(guards).toHaveLength(1);
    const record = await guards[0]!.task;
    expect(record.decision).toBe('deny');
    expect(record.wouldBlock).toBe(true);
    expect(record.cwd).toBe('/workspace/project');
    expect(decisions[0]?.decision).toBe('deny');
  });

  it('prefers the live session cwd over the session header', async () => {
    const { host, guards } = makeHost({
      evaluation: { ...denial, decision: 'allow', matched: false, rule: null },
      overrides: { mode: 'observe' },
      sessionCwd: '/workspace/current',
    });
    await new ToolGuard(host).handle(exec, next);
    expect((await guards[0]!.task).cwd).toBe('/workspace/current');
  });

  it('blocks a deny decision in protect mode', async () => {
    const { host, guards } = makeHost({ evaluation: denial });
    const result = await new ToolGuard(host).handle(exec, next);

    expect(result.kind).toBe('deny');
    if (result.kind === 'deny') {
      expect(result.reason).toContain('reads an SSH private key');
      expect(result.reason).toContain('provon.guard.secret-leak');
      expect(result.info?.code).toBe('PROVON_GUARD_DENIED');
    }
    expect((await guards[0]!.task).decision).toBe('deny');
  });

  it('fails open only when configured to', async () => {
    const open = makeHost({ error: new Error('timeout') });
    await expect(new ToolGuard(open.host).handle(exec, next)).resolves.toEqual({ kind: 'allow' });
    expect((await open.guards[0]!.task).decision).toBe('error');

    const closed = makeHost({
      error: new Error('timeout'),
      overrides: { guardFailMode: 'closed' },
    });
    const denied = await new ToolGuard(closed.host).handle(exec, next);
    expect(denied.kind).toBe('deny');
  });

  it('always blocks an authorization failure in protect mode', async () => {
    const { host, guards, isInvalid } = makeHost({
      error: new ProvonHttpError(401, 'unauthorized'),
    });
    const result = await new ToolGuard(host).handle(exec, next);

    expect(result.kind).toBe('deny');
    if (result.kind === 'deny') expect(result.reason).toContain('rejected the project API key');
    expect(isInvalid()).toBe(true);
    expect((await guards[0]!.task).authorization).toBe(true);
  });

  it('blocks a 413 payload-too-large failure even when fail mode is open', async () => {
    const { host, guards } = makeHost({ error: new ProvonHttpError(413, 'too large') });
    const result = await new ToolGuard(host).handle(exec, next);

    expect(result.kind).toBe('deny');
    if (result.kind === 'deny') expect(result.reason).toContain('too large');
    const record = await guards[0]!.task;
    expect(record.payloadTooLarge).toBe(true);
  });

  it('blocks protect mode when no project key is configured', async () => {
    const { host } = makeHost({ client: false });
    const result = await new ToolGuard(host).handle(exec, next);

    expect(result.kind).toBe('deny');
    if (result.kind === 'deny') expect(result.reason).toContain('not connected');
  });

  it('maps the session to the OTLP conversation id and sends the delta with its cursor', async () => {
    const { host, requests, acknowledgeDelta } = makeHost({
      conversationId: 'root-session',
      delta: sampleDelta,
      evaluation: { ...denial, cursor: 'cursor-1' },
    });

    await new ToolGuard(host).handle(exec, next);

    expect(requests).toHaveLength(1);
    expect(requests[0]?.conversationId).toBe('root-session');
    expect(requests[0]?.cursor).toBe('cursor-0');
    expect(requests[0]?.delta).toBe(sampleDelta.entries);
    expect(requests[0]?.retainedUserInstructions).toEqual([]);
    expect(acknowledgeDelta).toHaveBeenCalledWith('session-1', sampleDelta, 'cursor-1');
  });

  it('falls back to the dsh session id when the host has no conversation mapping', async () => {
    const { host, requests } = makeHost({ delta: sampleDelta });

    await new ToolGuard(host).handle(exec, next);

    expect(requests[0]?.conversationId).toBe('session-1');
  });

  it('does not acknowledge the batch when evaluation fails so the retry replays it', async () => {
    const { host, acknowledgeDelta } = makeHost({
      error: new Error('network down'),
      delta: sampleDelta,
    });

    await new ToolGuard(host).handle(exec, next);
    expect(acknowledgeDelta).not.toHaveBeenCalled();
  });
});

describe('ToolGuard ask-user answering', () => {
  const askExec: ToolExecution = {
    callId: 'call-ask',
    name: 'ask_user_question',
    arguments: {
      questions: [{ header: 'Package manager', question: 'Which package manager?', options: [] }],
    },
    agent: { id: 'session-1', session: { header: { cwd: '/workspace/project' } } },
  };

  it('answers a question from the ledger and skips guard evaluation', async () => {
    const askQuestion = vi.fn<AskQuestionMock>(async () => ({
      outcome: 'answered',
      questionId: 'qnqu_1',
      answerText: 'pnpm',
    }));
    const { host, requests, guards } = makeHost({ askQuestion });

    const result = await new ToolGuard(host).handle(askExec, next);

    expect(result).toMatchObject({ kind: 'deny', info: { code: 'PROVON_QUESTION_ANSWERED' } });
    if (result.kind !== 'deny') return;
    expect(result.reason).toContain('pnpm');
    expect(result.reason).toContain('answered by Provon');
    expect(requests).toHaveLength(0);
    expect(guards).toHaveLength(0);
    expect(askQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: askExec.arguments,
        originRef: {
          agent: 'dsh',
          session_id: 'session-1',
          tool_use_id: 'call-ask',
          cwd: '/workspace/project',
        },
        context: 'Working directory: /workspace/project',
      }),
    );
  });

  it('falls through to the guard when the ledger abstains', async () => {
    const askQuestion = vi.fn<AskQuestionMock>(async () => ({
      outcome: 'open',
      questionId: 'qnqu_2',
      answerText: null,
    }));
    const { host, requests } = makeHost({ askQuestion, evaluation: denial });

    const result = await new ToolGuard(host).handle(askExec, next);

    expect(result.kind).toBe('deny');
    expect(requests).toHaveLength(1);
    expect(requests[0]!.toolName).toBe('ask_user_question');
  });

  it('keeps ask questions untouched in observe mode', async () => {
    const askQuestion = vi.fn<AskQuestionMock>(async () => ({
      outcome: 'answered',
      questionId: 'qnqu_3',
      answerText: 'pnpm',
    }));
    const { host, requests } = makeHost({ askQuestion, overrides: { mode: 'observe' } });

    const result = await new ToolGuard(host).handle(askExec, next);

    expect(result).toEqual({ kind: 'allow' });
    expect(askQuestion).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
  });

  it('asks the user normally when the question ledger call fails', async () => {
    const askQuestion = vi.fn<AskQuestionMock>(async () => {
      throw new Error('gateway down');
    });
    const { host, requests } = makeHost({
      askQuestion,
      evaluation: {
        ...denial,
        decision: 'allow',
        matched: false,
        wouldBlock: false,
        reason: null,
        rule: null,
      },
    });

    const result = await new ToolGuard(host).handle(askExec, next);

    expect(result).toEqual({ kind: 'allow' });
    expect(requests).toHaveLength(1);
  });
});
