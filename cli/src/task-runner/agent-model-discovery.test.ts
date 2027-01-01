import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  discoverAgentModels,
  normalizeRunnerModels,
  parseAgentCliVersion,
  sameRunnerModels,
} from './agent-model-discovery.js';
import { dispatchableAgent } from './agents.js';

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function fakeCli(script: string): string {
  const directory = mkdtempSync(join(tmpdir(), 'provon-agent-model-discovery-'));
  directories.push(directory);
  const file = join(directory, 'agent');
  writeFileSync(file, `#!/usr/bin/env node\n${script}\n`);
  chmodSync(file, 0o755);
  return file;
}

describe('parseAgentCliVersion', () => {
  it('reads the first semantic version from CLI version output', () => {
    expect(parseAgentCliVersion('2.1.354 (Claude Code)\n')).toBe('2.1.354');
    expect(parseAgentCliVersion('codex-cli 0.158.0')).toBe('0.158.0');
    expect(parseAgentCliVersion('v1.2.3-beta.1')).toBe('1.2.3-beta.1');
    expect(parseAgentCliVersion('no version here')).toBeNull();
  });
});

describe('normalizeRunnerModels', () => {
  it('deduplicates ids and efforts, trims labels, and bounds the list', () => {
    expect(
      normalizeRunnerModels([
        { id: ' model-a ', label: ' A ', reasoning_efforts: ['low', ' low ', 'high'] },
        { id: 'model-a', label: 'Duplicate', reasoning_efforts: [] },
        { id: '', label: 'Blank', reasoning_efforts: [] },
        { id: 'model-b', label: '', reasoning_efforts: [] },
      ]),
    ).toEqual([
      { id: 'model-a', label: 'A', reasoning_efforts: ['low', 'high'] },
      { id: 'model-b', label: 'model-b', reasoning_efforts: [] },
    ]);
  });

  it('compares complete model lists', () => {
    const models = [{ id: 'a', label: 'A', reasoning_efforts: ['low'] }];
    expect(sameRunnerModels(models, [{ ...models[0]!, reasoning_efforts: ['low'] }])).toBe(true);
    expect(sameRunnerModels(models, [{ ...models[0]!, reasoning_efforts: ['high'] }])).toBe(false);
    expect(sameRunnerModels(models, [])).toBe(false);
  });
});

describe('discoverAgentModels', () => {
  it('uses fallback models without spawning when the agent does not list models', async () => {
    const pi = dispatchableAgent('pi')!;
    await expect(
      discoverAgentModels({ adapter: pi, command: '/does/not/exist', env: process.env }),
    ).resolves.toEqual({
      models: pi.fallbackModels,
      agentVersion: null,
      source: 'fallback',
      reason: 'this agent does not list its models',
    });
  });

  it.skipIf(process.platform === 'win32')(
    'returns discovered models and the CLI version for a codex agent',
    async () => {
      const command = fakeCli(`
        if (process.argv.includes('--version')) {
          process.stdout.write('codex-cli 0.158.0\\n');
          process.exit(0);
        }
        const readline = require('node:readline');
        const rl = readline.createInterface({ input: process.stdin });
        rl.on('line', (line) => {
          const message = JSON.parse(line);
          if (message.method === 'initialize') {
            process.stdout.write(JSON.stringify({ id: message.id, result: {} }) + '\\n');
          } else if (message.method === 'model/list') {
            process.stdout.write(JSON.stringify({
              id: message.id,
              result: {
                data: [{
                  model: 'gpt-6.2-sol',
                  displayName: 'GPT-6.2 Sol',
                  supportedReasoningEfforts: [{ reasoningEffort: 'low' }],
                }],
                nextCursor: null,
              },
            }) + '\\n');
          }
        });
      `);
      const codex = dispatchableAgent('codex')!;
      await expect(
        discoverAgentModels({ adapter: codex, command, env: process.env, timeoutMs: 5_000 }),
      ).resolves.toEqual({
        models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', reasoning_efforts: ['low'] }],
        agentVersion: '0.158.0',
        source: 'probe',
      });
    },
  );

  it.skipIf(process.platform === 'win32')(
    'falls back to the catalog models when discovery fails',
    async () => {
      const command = fakeCli(`
        if (process.argv.includes('--version')) {
          process.stdout.write('2.1.354 (Claude Code)\\n');
          process.exit(0);
        }
        process.exit(1);
      `);
      const claude = dispatchableAgent('claude-code')!;
      const result = await discoverAgentModels({
        adapter: claude,
        command,
        env: process.env,
        timeoutMs: 5_000,
      });
      expect(result.source).toBe('fallback');
      expect(result.models).toEqual(claude.fallbackModels);
      expect(result.agentVersion).toBe('2.1.354');
      expect(result.reason).toBeTruthy();
    },
  );

  it.skipIf(process.platform === 'win32')('bounds a hanging probe by its timeout', async () => {
    const command = fakeCli(`setInterval(() => {}, 1000);`);
    const claude = dispatchableAgent('claude-code')!;
    const result = await discoverAgentModels({
      adapter: claude,
      command,
      env: process.env,
      timeoutMs: 150,
    });
    expect(result.source).toBe('fallback');
    expect(result.models).toEqual(claude.fallbackModels);
  });
});
