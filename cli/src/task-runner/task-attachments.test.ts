import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentTaskAttachment } from '@provon/tasks/tasks';
import type { RunnerApi } from './api.js';
import { downloadTaskAttachments, safeAttachmentName } from './task-attachments.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'provon-task-attachments-'));
  directories.push(directory);
  return directory;
}

const screenshot: AgentTaskAttachment = {
  id: 'atca_1',
  kind: 'image',
  mime_type: 'image/png',
  size_bytes: 4,
  filename: 'shot 1.png',
};

describe('downloadTaskAttachments', () => {
  it('downloads each attachment into a stable per-task directory', async () => {
    const directory = await tempDir();
    const logs: string[] = [];
    const api = {
      async downloadAttachment(
        _token: string,
        _projectId: string,
        _runnerId: string,
        _runId: string,
        attachmentId: string,
      ) {
        expect(attachmentId).toBe('atca_1');
        return { contentType: 'image/png', bytes: new Uint8Array([1, 2, 3, 4]) };
      },
    } as unknown as RunnerApi;
    const local = await downloadTaskAttachments({
      api,
      token: 'token',
      projectId: 'project',
      runnerId: 'runner',
      runId: 'run-1',
      taskId: 'task-1',
      attachments: [screenshot],
      directory,
      log: (message) => logs.push(message),
    });
    expect(logs).toEqual([]);
    expect(local).toHaveLength(1);
    expect(local[0]!.path).toBe(join(directory, 'task-1.attachments', 'atca_1-shot_1.png'));
    expect(await readFile(local[0]!.path)).toEqual(Buffer.from([1, 2, 3, 4]));
  });

  it('logs a failed download and keeps the remaining attachments', async () => {
    const directory = await tempDir();
    const logs: string[] = [];
    const missing: AgentTaskAttachment = { ...screenshot, id: 'atca_missing', filename: null };
    const api = {
      async downloadAttachment(
        _token: string,
        _projectId: string,
        _runnerId: string,
        _runId: string,
        attachmentId: string,
      ) {
        if (attachmentId === 'atca_missing') throw new Error('not found');
        return { contentType: 'image/png', bytes: new Uint8Array([9]) };
      },
    } as unknown as RunnerApi;
    const local = await downloadTaskAttachments({
      api,
      token: 'token',
      projectId: 'project',
      runnerId: 'runner',
      runId: 'run-2',
      taskId: 'task-1',
      attachments: [missing, screenshot],
      directory,
      log: (message) => logs.push(message),
    });
    expect(logs).toEqual([expect.stringContaining('could not download attachment atca_missing')]);
    expect(local.map((entry) => entry.attachment.id)).toEqual(['atca_1']);
  });

  it('sanitizes attachment filenames and falls back to the mime extension', () => {
    expect(safeAttachmentName(screenshot)).toBe('shot_1.png');
    expect(safeAttachmentName({ ...screenshot, filename: null })).toBe('image.png');
    expect(
      safeAttachmentName({ ...screenshot, filename: '../../secret', mime_type: 'image/jpeg' }),
    ).toBe('.._.._secret');
  });
});
