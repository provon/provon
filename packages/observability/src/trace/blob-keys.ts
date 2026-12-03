import { blobProjectObjectDatePrefix, encodePathPart } from '@provon/observability/blob-keys';

export function traceAttachmentBlobKey(input: {
  projectId: string;
  timeMs: number;
  contentHash: string;
}): string {
  return `${blobProjectObjectDatePrefix({
    projectId: input.projectId,
    timeMs: input.timeMs,
    objectKind: 'trace-attachments',
  })}${encodePathPart(input.contentHash)}`;
}
