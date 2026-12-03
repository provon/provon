import { getBlobBodyStream } from '@provon/observability/blob-body';
import { type BlobStore } from '@provon/observability/blob-store';

export async function readBlobResponseBody(
  blobStore: BlobStore,
  key: string,
): Promise<BodyInit | null> {
  return getBlobBodyStream(blobStore, key);
}
