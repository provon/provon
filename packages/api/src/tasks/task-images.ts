import { blobProjectObjectDatePrefix, encodePathPart } from '@provon/observability/blob-keys';
import {
  MAX_AGENT_TASK_ATTACHMENT_IMAGES,
  MAX_AGENT_TASK_ATTACHMENT_IMAGE_BYTES,
  isAgentTaskAttachmentImageMimeType,
} from '@provon/tasks/tasks';

export const TASK_ATTACHMENT_OBJECT_KIND = 'task-attachments';

export interface TaskImageInput {
  filename: string | null;
  mimeType: string;
  bytes: Uint8Array;
}

export interface TaskImageValidationError {
  status: number;
  code: string;
  message: string;
}

export function validateTaskImages(
  images: readonly TaskImageInput[],
): TaskImageValidationError | null {
  if (images.length > MAX_AGENT_TASK_ATTACHMENT_IMAGES) {
    return {
      status: 400,
      code: 'TOO_MANY_IMAGES',
      message: `A message can include at most ${MAX_AGENT_TASK_ATTACHMENT_IMAGES} images.`,
    };
  }
  for (const image of images) {
    if (!isAgentTaskAttachmentImageMimeType(image.mimeType)) {
      return {
        status: 400,
        code: 'UNSUPPORTED_IMAGE_TYPE',
        message: 'Only PNG, JPEG, WebP, and GIF images are supported.',
      };
    }
    if (image.bytes.byteLength === 0) {
      return { status: 400, code: 'EMPTY_IMAGE', message: 'Image files cannot be empty.' };
    }
    if (image.bytes.byteLength > MAX_AGENT_TASK_ATTACHMENT_IMAGE_BYTES) {
      return {
        status: 413,
        code: 'IMAGE_TOO_LARGE',
        message: `Each image must be ${MAX_AGENT_TASK_ATTACHMENT_IMAGE_BYTES / (1024 * 1024)} MB or smaller.`,
      };
    }
  }
  return null;
}

export function taskAttachmentBlobKey(input: {
  projectId: string;
  createdAt: number;
  attachmentId: string;
}): string {
  return `${blobProjectObjectDatePrefix({
    projectId: input.projectId,
    timeMs: input.createdAt,
    objectKind: TASK_ATTACHMENT_OBJECT_KIND,
  })}${encodePathPart(input.attachmentId)}`;
}

export function safeTaskImageContentType(mimeType: string): string {
  return isAgentTaskAttachmentImageMimeType(mimeType)
    ? mimeType.toLowerCase()
    : 'application/octet-stream';
}
