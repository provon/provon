import {
  formatBytes,
  sanitizeTraceAttachments,
  sanitizeBase64String,
  summarizeBase64AttachmentContent,
  summarizeDataUriAttachment,
  type TraceAttachmentSummary,
  type TraceAttachmentReference,
} from '@provon/observability/trace/attachments';
import { apiUrl } from '$lib/api/origin';

export {
  formatBytes,
  sanitizeTraceAttachments,
  sanitizeBase64String,
  summarizeBase64AttachmentContent,
  summarizeDataUriAttachment,
  type TraceAttachmentSummary,
  type TraceAttachmentReference,
};

export interface TraceAttachmentItem {
  kind: 'remote-image' | 'inline-base64' | 'trace-attachment';
  src?: string;
  contentHash?: string;
  mimeType?: string;
  sizeBytes?: number;
  label: string;
}

const DATA_URI_PATTERN =
  /data:([a-zA-Z0-9][a-zA-Z0-9.+-]*\/[a-zA-Z0-9][a-zA-Z0-9.+-]*);base64,([A-Za-z0-9+/=\s]+)/g;
const IMAGE_URL_PATTERN = /https?:\/\/[^\s"'<>]+\.(?:png|jpe?g|gif|webp)(?:\?[^\s"'<>]*)?/gi;

export function extractTraceAttachmentItems(values: unknown[], limit = 6): TraceAttachmentItem[] {
  const attachments = new Map<string, TraceAttachmentItem>();

  for (const value of values) {
    collectTraceAttachmentReferences(value, attachments, limit);
    if (attachments.size >= limit) return [...attachments.values()];

    const text = asText(value);
    if (!text) continue;

    for (const match of text.matchAll(IMAGE_URL_PATTERN)) {
      const src = match[0];
      attachments.set(src, {
        kind: 'remote-image',
        src,
        label: 'remote image',
      });
      if (attachments.size >= limit) return [...attachments.values()];
    }

    for (const match of text.matchAll(DATA_URI_PATTERN)) {
      const dataUri = match[0];
      if (attachments.has(dataUri)) continue;

      const summary = summarizeDataUriAttachment(dataUri);
      attachments.set(dataUri, {
        kind: 'inline-base64',
        mimeType: summary?.mimeType,
        sizeBytes: summary?.sizeBytes,
        label: summary?.label ?? 'base64 attachment omitted',
      });
      if (attachments.size >= limit) return [...attachments.values()];
    }
  }

  return [...attachments.values()];
}

export function traceAttachmentUrl(input: {
  projectId: string;
  traceId: string;
  spanId?: string | null;
  item: TraceAttachmentItem;
}): string | null {
  if (input.item.kind !== 'trace-attachment' || !input.item.contentHash) {
    return null;
  }
  if (!input.spanId) return null;
  return apiUrl(
    `/v1/projects/${encodeURIComponent(input.projectId)}/traces/${encodeURIComponent(input.traceId)}/spans/${encodeURIComponent(input.spanId)}/attachments/${encodeURIComponent(input.item.contentHash)}`,
  );
}

export function attachmentSourceFromBase64Content(
  content: string,
  mimeType = 'application/octet-stream',
): TraceAttachmentItem {
  const summary = summarizeBase64AttachmentContent(content, mimeType);
  return {
    kind: 'inline-base64',
    mimeType: summary.mimeType,
    sizeBytes: summary.sizeBytes,
    label: summary.label,
  };
}

function asText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

function collectTraceAttachmentReferences(
  value: unknown,
  attachments: Map<string, TraceAttachmentItem>,
  limit: number,
): void {
  if (attachments.size >= limit || value === null || value === undefined) return;
  const reference = asTraceAttachmentReference(value);
  if (reference) {
    const item = reference.trace_attachment;
    attachments.set(item.contentHash, {
      kind: 'trace-attachment',
      contentHash: item.contentHash,
      mimeType: item.mimeType,
      sizeBytes: item.sizeBytes,
      label: `stored attachment (${item.mimeType}, ${formatBytes(item.sizeBytes)})`,
    });
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectTraceAttachmentReferences(entry, attachments, limit);
    return;
  }
  if (typeof value === 'object') {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      collectTraceAttachmentReferences(entry, attachments, limit);
    }
  }
}

export function asTraceAttachmentReference(value: unknown): TraceAttachmentReference | null {
  if (!value || typeof value !== 'object' || !('trace_attachment' in value)) return null;
  const attachment = (value as { trace_attachment?: unknown }).trace_attachment;
  if (!attachment || typeof attachment !== 'object') return null;
  const record = attachment as Record<string, unknown>;
  if (
    typeof record.contentHash !== 'string' ||
    typeof record.blobKey !== 'string' ||
    typeof record.mimeType !== 'string'
  ) {
    return null;
  }
  return value as TraceAttachmentReference;
}
