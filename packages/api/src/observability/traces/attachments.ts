import { parseBlobDateKey } from '@provon/observability/blob-keys';
import type { TraceAttachmentReference } from '@provon/observability/trace/attachments';
import { decodePathPart } from './pagination.js';

/**
 * Locating and safely serving trace attachment blobs.
 *
 * Attachment references are nested at arbitrary depth inside span payloads, so
 * finding one means walking the payload. Both the reference shape and the blob
 * key are verified before any blob is read, which is what stops a crafted
 * payload from reading another project's blobs.
 */

export function findTraceAttachmentReference(
  value: unknown,
  contentHash: string,
): TraceAttachmentReference['trace_attachment'] | null {
  if (!value || typeof value !== 'object') return null;

  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findTraceAttachmentReference(entry, contentHash);
      if (found) return found;
    }
    return null;
  }

  const maybe = (value as { trace_attachment?: unknown }).trace_attachment;
  if (maybe && typeof maybe === 'object') {
    const attachment = maybe as Record<string, unknown>;
    if (
      attachment.contentHash === contentHash &&
      typeof attachment.blobKey === 'string' &&
      typeof attachment.mimeType === 'string'
    ) {
      // Keep requiring the stored key shape so incomplete lookalikes are not
      // treated as attachment references; callers must still derive the read key.
      return attachment as TraceAttachmentReference['trace_attachment'];
    }
  }

  for (const entry of Object.values(value as Record<string, unknown>)) {
    const found = findTraceAttachmentReference(entry, contentHash);
    if (found) return found;
  }
  return null;
}

/** Confirms a blob key really belongs to this project's trace attachments. */
export function isProjectTraceAttachmentBlobKey(
  key: string,
  projectId: string,
  contentHash: string,
): boolean {
  const parsed = parseBlobDateKey(key);
  if (!parsed || parsed.projectId !== projectId || parsed.objectKind !== 'trace-attachments') {
    return false;
  }
  return decodePathPart(key.split('/').at(-1) ?? '') === contentHash;
}

/**
 * Narrows an attachment's content type to formats browsers render safely.
 *
 * Anything else is served as an opaque download so a stored payload cannot be
 * interpreted as active content in the dashboard's origin.
 */
export function safeAttachmentContentType(contentType: string): string {
  if (contentType.startsWith('image/')) return contentType;
  if (contentType === 'application/pdf') return contentType;
  return 'application/octet-stream';
}

/**
 * Serialises a value, refusing to send responses over `maxBytes`.
 *
 * Trace read models can balloon with large span windows, so the size is checked
 * before the body is committed.
 */
export function jsonWithResponseSizeLimit(value: unknown, maxBytes: number): Response {
  const body = JSON.stringify(value);
  const sizeBytes = new TextEncoder().encode(body).byteLength;
  if (sizeBytes > maxBytes) {
    return Response.json(
      { error: 'trace response is too large', maxBytes, sizeBytes },
      { status: 413 },
    );
  }
  return new Response(body, {
    headers: {
      'content-type': 'application/json; charset=UTF-8',
      'content-length': String(sizeBytes),
    },
  });
}
