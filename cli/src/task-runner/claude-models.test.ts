import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverClaudeModels, parseClaudeModelList } from './claude-models.js';

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function fakeClaude(script: string): string {
  const directory = mkdtempSync(join(tmpdir(), 'provon-claude-model-probe-'));
  directories.push(directory);
  const file = join(directory, 'claude');
  writeFileSync(file, `#!/usr/bin/env node\n${script}\n`);
  chmodSync(file, 0o755);
  return file;
}

const LIST_RESPONSE = JSON.stringify({
  type: 'control_response',
  response: {
    subtype: 'success',
    request_id: 'provon-model-discovery',
    response: {
      models: [
        {
          value: 'default',
          displayName: 'Default',
          supportsEffort: true,
          supportedEffortLevels: ['low', 'high'],
        },
        {
          value: 'claude-opus-5-5',
          displayName: 'Opus 5.5',
          supportsEffort: true,
          supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
        },
        { value: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5' },
        { value: 'claude-disabled', displayName: 'Disabled', disabled: true },
      ],
    },
  },
});

describe('parseClaudeModelList', () => {
  it('maps reported models, skips default and disabled rows, and reads effort levels', () => {
    expect(parseClaudeModelList(`${LIST_RESPONSE}\n`)).toEqual([
      {
        id: 'claude-opus-5-5',
        label: 'Opus 5.5',
        reasoning_efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', reasoning_efforts: [] },
    ]);
  });

  it('ignores noise lines and error responses', () => {
    const errorResponse = JSON.stringify({
      type: 'control_response',
      response: { subtype: 'error', request_id: 'provon-model-discovery' },
    });
    expect(parseClaudeModelList(`startup notice\n${errorResponse}\n`)).toEqual([]);
  });
});

describe('discoverClaudeModels', () => {
  it.skipIf(process.platform === 'win32')(
    'sends a list_models control request to the CLI and collects its reply',
    async () => {
      const command = fakeClaude(`
        const chunks = [];
        process.stdin.on('data', (chunk) => chunks.push(chunk));
        process.stdin.on('end', () => {
          const input = Buffer.concat(chunks).toString('utf8');
          if (!input.includes('"subtype":"list_models"')) {
            process.stderr.write('missing list_models request');
            process.exit(2);
          }
          process.stdout.write(${JSON.stringify(`${LIST_RESPONSE}\n`)});
          setInterval(() => {}, 1000);
        });
      `);
      await expect(
        discoverClaudeModels({ command, env: process.env, timeoutMs: 5_000 }),
      ).resolves.toEqual([
        {
          id: 'claude-opus-5-5',
          label: 'Opus 5.5',
          reasoning_efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        },
        { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', reasoning_efforts: [] },
      ]);
    },
  );

  it.skipIf(process.platform === 'win32')('fails when the CLI lists no models', async () => {
    const command = fakeClaude(`process.exit(0);`);
    await expect(
      discoverClaudeModels({ command, env: process.env, timeoutMs: 5_000 }),
    ).rejects.toThrow('claude listed no models');
  });
});
