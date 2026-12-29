import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentTaskAttachment } from '@provon/tasks/tasks';
import { errorMessage } from '../cli-errors.js';
import type { RunnerApi } from './api.js';

export interface LocalTaskAttachment {
  attachment: AgentTaskAttachment;
  path: string;
}

export interface DownloadTaskAttachmentsInput {
  api: RunnerApi;
  token: string;
  projectId: string;
  runnerId: string;
  runId: string;
  taskId: string;
  attachments: readonly AgentTaskAttachment[];
  /** Runner state directory where per-task attachment files are kept across runs. */
  directory: string;
  log: (message: string) => void;
}

/**
 * Fetch every image attached to the task thread into a per-task directory so the
 * agent can open it by absolute path. Downloads are best-effort: a missing image
 * is logged and the run proceeds with the rest.
 */
export async function downloadTaskAttachments(
  input: DownloadTaskAttachmentsInput,
): Promise<LocalTaskAttachment[]> {
  if (input.attachments.length === 0) return [];
  const taskDir = join(input.directory, `${input.taskId}.attachments`);
  try {
    await mkdir(taskDir, { recursive: true, mode: 0o700 });
  } catch (error) {
    input.log(`run ${input.runId}: could not prepare attachment directory: ${errorMessage(error)}`);
    return [];
  }
  const local: LocalTaskAttachment[] = [];
  for (const attachment of input.attachments) {
    try {
      const { bytes } = await input.api.downloadAttachment(
        input.token,
        input.projectId,
        input.runnerId,
        input.runId,
        attachment.id,
      );
      const file = join(taskDir, `${attachment.id}-${safeAttachmentName(attachment)}`);
      await writeFile(file, bytes, { mode: 0o600 });
      local.push({ attachment, path: file });
    } catch (error) {
      input.log(
        `run ${input.runId}: could not download attachment ${attachment.id}: ${errorMessage(error)}`,
      );
    }
  }
  return local;
}

export function safeAttachmentName(attachment: AgentTaskAttachment): string {
  const extension = extensionForMime(attachment.mime_type);
  const raw = attachment.filename?.trim() || `image.${extension}`;
  const cleaned = raw
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
  return cleaned || `image.${extension}`;
}

function extensionForMime(mimeType: string): string {
  switch (mimeType.toLowerCase()) {
    case 'image/png':
      return 'png';
    case 'image/jpeg':
      return 'jpg';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    default:
      return 'bin';
  }
}
