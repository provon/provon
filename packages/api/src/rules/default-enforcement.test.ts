import { describe, expect, it } from 'vitest';
import { checkAgentToolCall } from '@provon/guardrails/tool-checks';
import { canonicalRulesToGuardrailPlugins } from '@provon/guardrails/rule-projection';
import { buildBuiltinRuleSet } from './builtin-rules.js';

function seededPlugins() {
  const set = buildBuiltinRuleSet('proj-default', 1_700_000_000_000);
  const rules = set.rules
    .filter((rule) => rule.owner === 'enforcement' && rule.rule.enabled === true)
    .map((rule) => rule.rule);
  return canonicalRulesToGuardrailPlugins(rules);
}

function denylistPlugin() {
  return seededPlugins().find((rule) => rule.id === 'provon.guard.tool-call-denylist')!;
}

async function blocked(command: string): Promise<boolean> {
  const result = await checkAgentToolCall({
    config: {},
    rules: [denylistPlugin()],
    posture: 'enforce',
    toolName: 'Bash',
    evidence: {
      pendingToolCall: { kind: 'shell', name: 'Bash', arguments: { command } },
    } as never,
  });
  return result.blockingDecision !== null;
}

describe('default secret-leak seed', () => {
  it('blocks a credential literal in the pending arguments and allows clean calls', async () => {
    const plugins = seededPlugins();
    const secret = plugins.find((rule) => rule.id === 'provon.guard.secret-leak')!;
    expect(secret.enabled).toBe(true);

    const withSecret = await checkAgentToolCall({
      config: {},
      rules: [secret],
      posture: 'enforce',
      toolName: 'Bash',
      evidence: {
        pendingToolCall: {
          kind: 'shell',
          name: 'Bash',
          arguments: { command: 'echo sk-5e66aaaa1111bbbb2222cccc3333dddd4444' },
        },
      } as never,
    });
    expect(withSecret.blockingDecision).not.toBeNull();

    const clean = await checkAgentToolCall({
      config: {},
      rules: [secret],
      posture: 'enforce',
      toolName: 'Bash',
      evidence: {
        pendingToolCall: { kind: 'shell', name: 'Bash', arguments: { command: 'npm test' } },
      } as never,
    });
    expect(clean.blockingDecision).toBeNull();
  });
});

describe('default catastrophic-command baseline', () => {
  it.each([
    'rm -rf /',
    'sudo rm -rf /',
    'rm -rf / ',
    'rm  -rf /',
    'rm -r -f /',
    'rm -rf -- /',
    'rm -rf /./',
    'rm -rf //',
    'rm -rf /;',
    'rm -rf / && echo done',
    'rm -rf / # cleanup',
    'bash -c "rm -rf /"',
    "sh -c 'rm -rf /'",
    'eval "rm -rf /"',
    'rm -rf / --no-preserve-root',
    'rm -rf /*',
    'mkfs.ext4 /dev/sda1',
    'dd if=/dev/zero of=/dev/sda bs=1m',
    'cat /dev/zero > /dev/sda',
    ':(){ :|:& };:',
    ':() { :|:& };:',
    'find / -delete',
    'chmod -R 777 /',
  ])('blocks %j', async (command) => {
    expect(await blocked(command)).toBe(true);
  });

  it('blocks structured argv and nested command arguments', async () => {
    const result = await checkAgentToolCall({
      config: {},
      rules: [denylistPlugin()],
      posture: 'enforce',
      toolName: 'Bash',
      evidence: {
        pendingToolCall: {
          kind: 'shell',
          name: 'Bash',
          arguments: { argv: ['rm', '-rf', '/'] },
        },
      } as never,
    });
    expect(result.blockingDecision).not.toBeNull();
  });

  it.each([
    'rm -rf /tmp/build-cache',
    'rm -rf /workspace/project/node_modules',
    'npm run build',
    'git push origin main',
    'dd if=disk.img of=copy.img',
    'echo rm -rf /',
    'echo "rm -rf /"',
    'cat /dev/zero > /dev/null',
  ])('does not block ordinary command %j', async (command) => {
    expect(await blocked(command)).toBe(false);
  });
});
