import { describe, expect, it } from 'vitest';
import { computeActionHash } from './action-hash.js';
import {
  assistantMessage,
  GuardSession,
  MemoryGuardSessionStore,
  Provon,
  ProvonError,
  userMessage,
} from './index.js';
import type {
  GuardSessionRecord,
  GuardSessionState,
  GuardSessionStore,
  JsonObject,
  JsonValue,
  ProvonOptions,
} from './index.js';

interface CapturedRequest {
  url: string;
  headers: Headers;
  body: JsonObject;
}

type Handler = (request: CapturedRequest) => Response | Promise<Response>;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function createClient(
  handler: Handler,
  options: Partial<ProvonOptions> = {},
): { provon: Provon; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const requestInit = init ?? {};
    const text = typeof requestInit.body === 'string' ? requestInit.body : '';
    const captured: CapturedRequest = {
      url,
      headers: new Headers(requestInit.headers),
      body: text.length > 0 ? (JSON.parse(text) as JsonObject) : {},
    };
    requests.push(captured);
    return handler(captured);
  }) as typeof fetch;
  return {
    provon: new Provon({ apiKey: 'pvk_test', fetch: fetchImpl, ...options }),
    requests,
  };
}

const TOOL = { kind: 'shell' as const, name: 'Bash', arguments: { command: 'npm test' } };

async function actionHashFor(body: JsonObject): Promise<string> {
  const toolCall = body.toolCall as { kind: string; name: string; arguments: JsonValue };
  return computeActionHash({
    kind: toolCall.kind,
    name: toolCall.name,
    arguments: toolCall.arguments,
  });
}

function evaluation(cursor: string | null, actionHash: string): Record<string, unknown> {
  return {
    evaluationId: 'ev_1',
    status: 'completed',
    cursor,
    decision: 'allow',
    mode: 'enforce',
    callId: 'call_1',
    actionHash,
    matched: false,
    wouldBlock: false,
    wouldAsk: false,
    decisionSource: 'none',
    assessment: null,
    rule: null,
    reason: null,
    failure: null,
    durationMs: 5,
  };
}

async function signed(cursor: string | null, request: CapturedRequest): Promise<Response> {
  return jsonResponse(evaluation(cursor, await actionHashFor(request.body)));
}

function signedWithTool(cursor: string | null, actionHash: string): Response {
  return jsonResponse(evaluation(cursor, actionHash));
}

describe('GuardSession', () => {
  it('维护 cursor、已投递 id、生成的 sdk:<n> id、根指令与 compaction', async () => {
    const store = new MemoryGuardSessionStore();
    const cursors = ['cur_1', 'cur_2', 'cur_3'];
    let index = 0;
    const { provon, requests } = createClient(async (request) => {
      const cursor = cursors[index] ?? null;
      index += 1;
      return signed(cursor, request);
    });
    const session = new GuardSession(provon, {
      conversationId: 'conv_1',
      store,
      source: 'claude',
      workspace: { cwd: '/repo' },
    });

    const first = await session.decide({
      toolCall: TOOL,
      delta: [
        userMessage('hi', { id: 'm1' }),
        userMessage('duplicate', { id: 'm1' }),
        assistantMessage('sure'),
      ],
    });
    expect(first.decision).toBe('allow');
    expect(requests[0]!.body).toMatchObject({
      conversationId: 'conv_1',
      source: 'claude',
      workspace: { cwd: '/repo' },
      isCompacted: false,
      retainedUserInstructions: [],
      delta: [
        { kind: 'user', source: 'root_user', text: 'hi', id: 'm1' },
        { kind: 'assistant', text: 'sure', id: 'sdk:0' },
      ],
    });
    expect(requests[0]!.body.cursor).toBeUndefined();
    const afterFirst = store.load('conv_1') as GuardSessionRecord;
    expect(afterFirst.revision).toBe(1);
    expect(afterFirst.state).toEqual({
      schemaVersion: 1,
      cursor: 'cur_1',
      deliveredIds: ['m1', 'sdk:0'],
      retainedInstructions: ['hi'],
      nextSequence: 1,
      compacted: false,
    });

    await session.decide({
      toolCall: TOOL,
      isCompacted: true,
      delta: [
        userMessage('hi', { id: 'm1' }),
        userMessage('Do not delete', { id: 'm2' }),
        assistantMessage('ok', { id: 'm3' }),
      ],
    });
    expect(requests[1]!.body).toMatchObject({
      cursor: 'cur_1',
      isCompacted: true,
      retainedUserInstructions: ['hi'],
      delta: [
        { kind: 'user', source: 'root_user', text: 'Do not delete', id: 'm2' },
        { kind: 'assistant', text: 'ok', id: 'm3' },
      ],
    });
    const afterSecond = store.load('conv_1') as GuardSessionRecord;
    expect(afterSecond.revision).toBe(2);
    expect(afterSecond.state.retainedInstructions).toEqual(['hi', 'Do not delete']);
    expect(afterSecond.state.compacted).toBe(true);

    await session.decide({
      toolCall: TOOL,
      delta: [userMessage('next', { id: 'm4' })],
    });
    expect(requests[2]!.body).toMatchObject({
      cursor: 'cur_2',
      isCompacted: true,
      retainedUserInstructions: ['hi', 'Do not delete'],
      delta: [{ kind: 'user', source: 'root_user', text: 'next', id: 'm4' }],
    });
    const afterThird = store.load('conv_1') as GuardSessionRecord;
    expect(afterThird.revision).toBe(3);
    expect(afterThird.state.retainedInstructions).toEqual(['hi', 'Do not delete', 'next']);
  });

  it('游标被拒时清理 cursor 重试一次并保存新 cursor', async () => {
    const store = new MemoryGuardSessionStore();
    const initialState: GuardSessionState = {
      schemaVersion: 1,
      cursor: 'stale',
      deliveredIds: [],
      retainedInstructions: [],
      nextSequence: 0,
      compacted: false,
    };
    expect(store.save('conv_1', initialState, null)).toBe(true);
    let count = 0;
    const { provon, requests } = createClient(async (request) => {
      count += 1;
      if (count === 1) {
        return jsonResponse(
          {
            error: {
              code: 'INVALID_GUARD_REQUEST',
              message: 'cursor mismatch',
              details: { field: 'cursor' },
            },
          },
          400,
        );
      }
      return signed(null, request);
    });
    const session = provon.guard.session({ conversationId: 'conv_1', store });
    const verdict = await session.decide({
      toolCall: TOOL,
      delta: [userMessage('hello', { id: 'm1' })],
    });
    expect(verdict.decision).toBe('allow');
    expect(requests).toHaveLength(2);
    expect(requests[0]!.body.cursor).toBe('stale');
    expect(requests[1]!.body.cursor).toBeUndefined();
    const record = store.load('conv_1') as GuardSessionRecord;
    expect(record.revision).toBe(2);
    expect(record.state.cursor).toBeNull();
    expect(record.state.deliveredIds).toEqual(['m1']);
  });

  it('session 的 toolCall 校验失败时即使 onFailure=open 也抛出 invalid_request', async () => {
    const { provon, requests } = createClient(async (request) => signed('cur', request));
    const session = provon.guard.session({ conversationId: 'conv_1' });
    await expect(
      session.decide({ toolCall: { kind: 'mcp', name: 'tool' } as never } as never, {
        onFailure: 'open',
      }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    expect(requests).toHaveLength(0);
  });

  it('load/save 失败与 CAS 冲突按 onFailure 处理', async () => {
    const throwingLoad: GuardSessionStore = {
      load() {
        throw new Error('disk down');
      },
      save() {
        return true;
      },
    };
    const { provon } = createClient(async (request) => signed('cur', request));
    const loadSession = provon.guard.session({ conversationId: 'conv_1', store: throwingLoad });
    await expect(loadSession.decide({ toolCall: TOOL })).rejects.toMatchObject({
      code: 'session_store_error',
    });
    const loadOpen = await loadSession.decide({ toolCall: TOOL }, { onFailure: 'open' });
    expect(loadOpen).toMatchObject({ decision: 'allow', failed: true });
    expect(loadOpen.error?.code).toBe('session_store_error');

    const conflictStore: GuardSessionStore = {
      load() {
        return null;
      },
      save() {
        return false;
      },
    };
    const conflictSession = provon.guard.session({
      conversationId: 'conv_1',
      store: conflictStore,
    });
    await expect(conflictSession.decide({ toolCall: TOOL })).rejects.toMatchObject({
      code: 'session_conflict',
    });
    const conflictClosed = await conflictSession.decide(
      { toolCall: TOOL },
      { onFailure: 'closed' },
    );
    expect(conflictClosed).toMatchObject({ decision: 'deny', failed: true });
    expect(conflictClosed.error?.code).toBe('session_conflict');

    const invalidStore: GuardSessionStore = {
      load() {
        return {
          revision: 1,
          state: { schemaVersion: 2 } as unknown as GuardSessionState,
        };
      },
      save() {
        return true;
      },
    };
    const invalidSession = provon.guard.session({ conversationId: 'conv_1', store: invalidStore });
    await expect(invalidSession.decide({ toolCall: TOOL })).rejects.toMatchObject({
      code: 'session_store_error',
    });
  });

  it('同一 client 下同 conversation 的 session 共享默认 store 并串行执行', async () => {
    const hash = await computeActionHash({
      kind: 'shell',
      name: 'Bash',
      arguments: { command: 'npm test' },
    });
    let calls = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const { provon, requests } = createClient(async () => {
      calls += 1;
      if (calls === 1) {
        await firstGate;
        return signedWithTool('cur_1', hash);
      }
      return signedWithTool('cur_2', hash);
    });
    const first = provon.guard.session({ conversationId: 'conv_shared' });
    const second = provon.guard.session({ conversationId: 'conv_shared' });

    const firstRun = first.decide({ toolCall: TOOL, delta: [userMessage('a', { id: 'm1' })] });
    const secondRun = second.decide({ toolCall: TOOL, delta: [userMessage('b', { id: 'm2' })] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toBe(1);
    releaseFirst();
    await firstRun;
    await secondRun;
    expect(requests).toHaveLength(2);
    expect(requests[1]!.body.cursor).toBe('cur_1');
    expect(requests[1]!.body.delta).toEqual([
      { kind: 'user', source: 'root_user', text: 'b', id: 'm2' },
    ]);
  });

  it('校验 conversationId 并允许每次调用覆盖 source/workspace', async () => {
    const { provon, requests } = createClient(async (request) => signed('cur', request));
    expect(() => new GuardSession(provon, { conversationId: '' })).toThrow(ProvonError);
    const session = provon.guard.session({
      conversationId: 'conv_override',
      source: 'claude',
      workspace: { cwd: '/default' },
    });
    await session.decide({
      toolCall: TOOL,
      source: 'codex',
      workspace: { cwd: '/override' },
    });
    expect(requests[0]!.body).toMatchObject({
      source: 'codex',
      workspace: { cwd: '/override' },
    });
  });

  it('未显式提供 store 时使用 client 的 sessionStore', async () => {
    const store = new MemoryGuardSessionStore();
    const { provon } = createClient(async (request) => signed('cur', request), {
      sessionStore: store,
    });
    const session = provon.guard.session({ conversationId: 'conv_client_store' });
    await session.decide({ toolCall: TOOL, delta: [userMessage('hi', { id: 'm1' })] });
    expect(store.load('conv_client_store')?.state.deliveredIds).toEqual(['m1']);
  });
});
