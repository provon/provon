import { describe, expect, it } from 'vitest';
import { ProvonHttpError, type GuardEvaluation, type ProvonClient } from './client.js';
import { resolveConfig, type Config } from './config.js';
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
  mode: 'enforce',
  matched: true,
  wouldBlock: true,
  rule: { pluginId: 'provon.guard.secret-leak', action: 'block' },
  reason: 'reads an SSH private key',
};

function makeHost(options: {
  evaluation?: GuardEvaluation;
  error?: unknown;
  client?: boolean;
  overrides?: Partial<Config>;
  sessionCwd?: string;
}) {
  const decisions: LastGuardDecision[] = [];
  const guards: Array<{ exec: ToolExecution; task: Promise<GuardDecisionRecord> }> = [];
  let invalidKey = false;
  const client =
    options.client === false
      ? null
      : ({
          evaluate: async () => {
            if (options.error) throw options.error;
            return options.evaluation ?? denial;
          },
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
    markInvalidKey: () => {
      invalidKey = true;
    },
  };
  return { host, decisions, guards, isInvalid: () => invalidKey };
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

  it('blocks protect mode when no project key is configured', async () => {
    const { host } = makeHost({ client: false });
    const result = await new ToolGuard(host).handle(exec, next);

    expect(result.kind).toBe('deny');
    if (result.kind === 'deny') expect(result.reason).toContain('not connected');
  });
});
