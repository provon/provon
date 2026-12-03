import { describe, expect, it } from 'vitest';
import type { OTelSpan } from '@provon/telemetry-schema';
import { ProvonHttpError, type GuardEvaluation, type ProvonClient } from './client.js';
import { resolveConfig, type Config } from './config.js';
import type { GuardHost, LastGuardDecision } from './guard.js';
import { ToolGuard } from './guard.js';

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
  rule: { pluginId: 'secret-access', action: 'block' },
  reason: 'reads an SSH private key',
};

function makeHost(options: {
  evaluation?: GuardEvaluation;
  error?: unknown;
  client?: boolean;
  overrides?: Partial<Config>;
}) {
  const spans: OTelSpan[] = [];
  const decisions: LastGuardDecision[] = [];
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
    exportSpans: (batch) => spans.push(...batch),
    recordLastDecision: (decision) => decisions.push(decision),
    resourceAttributes: () => ({ 'service.name': 'deepseek-harness' }),
  };
  return { host, spans, decisions };
}

const exec = {
  callId: 'call-1',
  name: 'Bash',
  arguments: { command: 'cat ~/.ssh/id_rsa' },
  agent: { id: 'session-1' },
};

const next = async () => ({ kind: 'allow' as const });

describe('ToolGuard', () => {
  it('never blocks in observe mode and records the decision in the background', async () => {
    const { host, spans, decisions } = makeHost({
      evaluation: denial,
      overrides: { mode: 'observe' },
    });
    const result = await new ToolGuard(host).handle(exec, next);

    expect(result).toEqual({ kind: 'allow' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(decisions[0]?.decision).toBe('deny');
    expect(spans[0]?.name).toBe('provon.guard.tool_call');
    expect(spans[0]?.attributes['provon.guard.would_block']).toBe(true);
  });

  it('blocks a deny decision in protect mode', async () => {
    const { host } = makeHost({ evaluation: denial });
    const result = await new ToolGuard(host).handle(exec, next);

    expect(result.kind).toBe('deny');
    if (result.kind === 'deny') {
      expect(result.reason).toContain('reads an SSH private key');
      expect(result.info?.code).toBe('PROVON_GUARD_DENIED');
    }
  });

  it('fails open only when configured to', async () => {
    const open = makeHost({ error: new Error('timeout') });
    await expect(new ToolGuard(open.host).handle(exec, next)).resolves.toEqual({ kind: 'allow' });

    const closed = makeHost({
      error: new Error('timeout'),
      overrides: { guardFailMode: 'closed' },
    });
    const denied = await new ToolGuard(closed.host).handle(exec, next);
    expect(denied.kind).toBe('deny');
  });

  it('always blocks an authorization failure in protect mode', async () => {
    const { host } = makeHost({ error: new ProvonHttpError(401, 'unauthorized') });
    const result = await new ToolGuard(host).handle(exec, next);

    expect(result.kind).toBe('deny');
    if (result.kind === 'deny') expect(result.reason).toContain('rejected the project API key');
  });

  it('blocks protect mode when no project key is configured', async () => {
    const { host } = makeHost({ client: false });
    const result = await new ToolGuard(host).handle(exec, next);

    expect(result.kind).toBe('deny');
    if (result.kind === 'deny') expect(result.reason).toContain('not connected');
  });
});
