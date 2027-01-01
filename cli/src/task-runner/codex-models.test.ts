import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverCodexModels, parseCodexModelPage } from './codex-models.js';

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function fakeCodex(script: string): string {
  const directory = mkdtempSync(join(tmpdir(), 'provon-codex-model-probe-'));
  directories.push(directory);
  const file = join(directory, 'codex');
  writeFileSync(file, `#!/usr/bin/env node\n${script}\n`);
  chmodSync(file, 0o755);
  return file;
}

describe('parseCodexModelPage', () => {
  it('maps visible models and their reasoning efforts, keeping the next cursor', () => {
    expect(
      parseCodexModelPage({
        data: [
          {
            model: 'gpt-6.2-sol',
            displayName: 'GPT-6.2 Sol',
            supportedReasoningEfforts: [
              { reasoningEffort: 'low' },
              { reasoningEffort: 'high', description: 'Deep' },
              { reasoningEffort: 'low' },
            ],
          },
          { model: 'hidden-row', displayName: 'Hidden', hidden: true },
          { id: 'gpt-6.1-terra', displayName: 'GPT-6.1 Terra' },
          { displayName: 'Missing id' },
        ],
        nextCursor: 'cursor-2',
      }),
    ).toEqual({
      models: [
        {
          id: 'gpt-6.2-sol',
          label: 'GPT-6.2 Sol',
          reasoning_efforts: ['low', 'high'],
        },
        { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', reasoning_efforts: [] },
      ],
      nextCursor: 'cursor-2',
    });
  });

  it('ignores malformed responses', () => {
    expect(parseCodexModelPage(null)).toEqual({ models: [], nextCursor: null });
    expect(parseCodexModelPage({ data: 'nope', nextCursor: '  ' })).toEqual({
      models: [],
      nextCursor: null,
    });
  });
});

describe('discoverCodexModels', () => {
  it.skipIf(process.platform === 'win32')(
    'handshakes with codex app-server and pages through model/list',
    async () => {
      const command = fakeCodex(`
        const readline = require('node:readline');
        const rl = readline.createInterface({ input: process.stdin });
        rl.on('line', (line) => {
          const message = JSON.parse(line);
          if (message.method === 'initialize') {
            process.stdout.write(JSON.stringify({ id: message.id, result: {} }) + '\\n');
          } else if (message.method === 'model/list') {
            const page = message.params.cursor
              ? {
                  data: [
                    {
                      model: 'gpt-6.1-terra',
                      displayName: 'GPT-6.1 Terra',
                      supportedReasoningEfforts: [{ reasoningEffort: 'medium' }],
                    },
                  ],
                  nextCursor: null,
                }
              : {
                  data: [
                    {
                      model: 'gpt-6.2-sol',
                      displayName: 'GPT-6.2 Sol',
                      supportedReasoningEfforts: [
                        { reasoningEffort: 'low' },
                        { reasoningEffort: 'high' },
                      ],
                    },
                    { model: 'hidden-row', displayName: 'Hidden', hidden: true },
                  ],
                  nextCursor: 'page-2',
                };
            process.stdout.write(JSON.stringify({ id: message.id, result: page }) + '\\n');
          }
        });
      `);
      await expect(
        discoverCodexModels({ command, env: process.env, timeoutMs: 5_000 }),
      ).resolves.toEqual([
        {
          id: 'gpt-6.2-sol',
          label: 'GPT-6.2 Sol',
          reasoning_efforts: ['low', 'high'],
        },
        {
          id: 'gpt-6.1-terra',
          label: 'GPT-6.1 Terra',
          reasoning_efforts: ['medium'],
        },
      ]);
    },
  );

  it.skipIf(process.platform === 'win32')('fails when the app-server exits early', async () => {
    const command = fakeCodex(`process.stderr.write('no app server'); process.exit(1);`);
    await expect(
      discoverCodexModels({ command, env: process.env, timeoutMs: 5_000 }),
    ).rejects.toThrow('exited with code 1');
  });
});
