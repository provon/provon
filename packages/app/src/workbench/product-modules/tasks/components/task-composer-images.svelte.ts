import {
  AGENT_TASK_ATTACHMENT_IMAGE_MIME_TYPES,
  MAX_AGENT_TASK_ATTACHMENT_IMAGES,
  MAX_AGENT_TASK_ATTACHMENT_IMAGE_BYTES,
  isAgentTaskAttachmentImageMimeType,
} from '@provon/tasks/tasks';

export interface PendingTaskImage {
  id: string;
  file: File;
  previewUrl: string;
}

export const TASK_IMAGE_MAX_COUNT = MAX_AGENT_TASK_ATTACHMENT_IMAGES;
export const TASK_IMAGE_MAX_MB = MAX_AGENT_TASK_ATTACHMENT_IMAGE_BYTES / (1024 * 1024);
export const TASK_IMAGE_ACCEPT = AGENT_TASK_ATTACHMENT_IMAGE_MIME_TYPES.join(',');

/** Image files carried by a paste event, including copied screenshots. */
export function clipboardImageFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files: File[] = [];
  for (const item of data.items) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile();
    if (!file) continue;
    if (
      !item.type.toLowerCase().startsWith('image/') &&
      !file.type.toLowerCase().startsWith('image/')
    ) {
      continue;
    }
    files.push(file);
  }
  if (files.length === 0) {
    for (const file of data.files) {
      if (file.type.toLowerCase().startsWith('image/')) files.push(file);
    }
  }
  return files;
}

function namedImageFile(file: File, index: number): File {
  if (file.name.trim()) return file;
  const subtype = file.type.toLowerCase().split('/')[1] ?? 'png';
  const extension = subtype === 'jpeg' ? 'jpg' : subtype.replace(/[^a-z0-9]/g, '') || 'png';
  return new File([file], `pasted-image-${index}.${extension}`, {
    type: file.type,
    lastModified: file.lastModified,
  });
}

/**
 * Pending image attachments shared by the task comment box and the task chat
 * box: clipboard paste, file picker validation, previews and cleanup.
 */
export function createTaskComposerImages() {
  let images = $state<PendingTaskImage[]>([]);
  let error = $state<string | null>(null);
  let counter = 0;

  function append(files: readonly File[]): void {
    if (files.length === 0) return;
    let message: string | null = null;
    const next = [...images];
    for (const file of files) {
      if (next.length >= TASK_IMAGE_MAX_COUNT) {
        message = `You can attach up to ${TASK_IMAGE_MAX_COUNT} images.`;
        break;
      }
      if (!isAgentTaskAttachmentImageMimeType(file.type)) {
        message = 'Only PNG, JPEG, WebP, and GIF images are supported.';
        continue;
      }
      if (file.size === 0) {
        message = 'Image files cannot be empty.';
        continue;
      }
      if (file.size > MAX_AGENT_TASK_ATTACHMENT_IMAGE_BYTES) {
        message = `Each image must be ${TASK_IMAGE_MAX_MB} MB or smaller.`;
        continue;
      }
      counter += 1;
      const named = namedImageFile(file, counter);
      next.push({
        id: `task-image-${counter}`,
        file: named,
        previewUrl: URL.createObjectURL(named),
      });
    }
    images = next;
    error = message;
  }

  function remove(id: string): void {
    const image = images.find((candidate) => candidate.id === id);
    if (image) URL.revokeObjectURL(image.previewUrl);
    images = images.filter((candidate) => candidate.id !== id);
    error = null;
  }

  function clear(): void {
    for (const image of images) URL.revokeObjectURL(image.previewUrl);
    images = [];
    error = null;
  }

  function dispose(): void {
    for (const image of images) URL.revokeObjectURL(image.previewUrl);
    images = [];
  }

  function handlePaste(event: ClipboardEvent): boolean {
    const files = clipboardImageFiles(event.clipboardData);
    if (files.length === 0) return false;
    event.preventDefault();
    error = null;
    append(files);
    return true;
  }

  return {
    get images() {
      return images;
    },
    get error() {
      return error;
    },
    set error(value: string | null) {
      error = value;
    },
    append,
    remove,
    clear,
    dispose,
    handlePaste,
  };
}
