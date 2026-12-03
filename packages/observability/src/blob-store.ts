export interface BlobPutInput {
  key: string;
  body: BlobBody;
}

export interface BlobPutStreamInput {
  key: string;
  body: ReadableStream<Uint8Array>;
  sizeBytes?: number;
}

export interface BlobPutResult {
  key: string;
  sizeBytes: number;
  /** Stable non-cryptographic content fingerprint for change detection and idempotency. */
  contentHash: string;
}

export type BlobBody = string | Uint8Array;

export interface BlobListEntry {
  key: string;
}

export interface BlobDeletePrefixResult {
  deleted: number;
}

export interface BlobReader {
  get(key: string): Promise<BlobBody | null>;
}

export interface BlobWriter {
  put(input: BlobPutInput): Promise<BlobPutResult>;
}

export interface BlobStreamReader {
  getStream(key: string): Promise<ReadableStream<Uint8Array> | null>;
}

export interface BlobStreamWriter {
  putStream(input: BlobPutStreamInput): Promise<BlobPutResult>;
}

export interface BlobKeyDeleter {
  delete(key: string): Promise<void>;
}

export interface BlobBatchDeleter {
  deleteMany(keys: readonly string[]): Promise<void>;
}

export interface BlobPrefixLister {
  listPrefix(prefix: string): AsyncIterable<BlobListEntry>;
}

export interface BlobPrefixDeleter {
  deletePrefix(prefix: string): Promise<BlobDeletePrefixResult>;
}

export interface BlobStore extends BlobReader, BlobWriter {
  putStream?(input: BlobPutStreamInput): Promise<BlobPutResult>;
  getStream?(key: string): Promise<ReadableStream<Uint8Array> | null>;
  delete?(key: string): Promise<void>;
  deleteMany?(keys: readonly string[]): Promise<void>;
  listPrefix?(prefix: string): AsyncIterable<BlobListEntry>;
  deletePrefix?(prefix: string): Promise<BlobDeletePrefixResult>;
}
