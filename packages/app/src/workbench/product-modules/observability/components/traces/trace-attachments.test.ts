import { describe, expect, it } from 'vitest';
import {
  asTraceAttachmentReference,
  extractTraceAttachmentItems,
  traceAttachmentUrl,
} from './trace-attachments';

describe('trace attachment view helpers', () => {
  it('extracts trace_attachment references from nested trace values', () => {
    const items = extractTraceAttachmentItems([
      {
        message: {
          trace_attachment: {
            contentHash: 'attachment_1',
            blobKey: 'projects/project_1/blobs/1970/01/01/trace-attachments/attachment_1',
            mimeType: 'image/png',
            sizeBytes: 42,
            sha256: 'hash',
            source: 'data_uri',
          },
        },
      },
    ]);

    expect(items).toEqual([
      {
        kind: 'trace-attachment',
        contentHash: 'attachment_1',
        mimeType: 'image/png',
        sizeBytes: 42,
        label: 'stored attachment (image/png, 42 B)',
      },
    ]);
  });

  it('builds attachment URLs from ids without exposing blob keys in the browser URL', () => {
    expect(
      traceAttachmentUrl({
        projectId: 'project/1',
        traceId: 'trace/1',
        spanId: 'span/1',
        item: {
          kind: 'trace-attachment',
          contentHash: 'attachment/1',
          label: 'stored attachment',
        },
      }),
    ).toBe('/v1/projects/project%2F1/traces/trace%2F1/spans/span%2F1/attachments/attachment%2F1');
  });

  it('requires a span id for trace attachment URLs', () => {
    expect(
      traceAttachmentUrl({
        projectId: 'project_1',
        traceId: 'trace_1',
        item: {
          kind: 'trace-attachment',
          contentHash: 'attachment_1',
          label: 'stored attachment',
        },
      }),
    ).toBeNull();
  });

  it('does not treat incomplete objects as trace attachment references', () => {
    expect(
      asTraceAttachmentReference({ trace_attachment: { contentHash: 'attachment_1' } }),
    ).toBeNull();
    expect(
      asTraceAttachmentReference({
        trace_attachment: { contentHash: 'attachment_1', blobKey: 'k', mimeType: 'image/png' },
      }),
    ).toEqual({
      trace_attachment: {
        contentHash: 'attachment_1',
        blobKey: 'k',
        mimeType: 'image/png',
      },
    });
  });
});
