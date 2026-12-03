/**
 * OTLP ingest pipeline identity mint:
 *
 * - `createIngestJobId`: producer-enqueued job descriptor id (prefix `obij`).
 * - `createIngestQueueWorkerId`: queue consumer lease holder id (prefix `obwk`).
 *
 * Both bodies are hyphen-free UUIDv7 hex strings rendered by the `uuid`
 * package. Production callers omit the options; tests pass uuid
 * `Version7Options` to reproduce a body. This module serves only the ingest
 * responsibility and does not expose a generic UUID generator.
 */
import { v7, type Version7Options } from 'uuid';

/** Enqueued job descriptor id. */
export function createIngestJobId(options?: Version7Options): string {
  return `obij${v7(options).replace(/-/g, '')}`;
}

/** Queue consumer (worker) lease holder id. */
export function createIngestQueueWorkerId(options?: Version7Options): string {
  return `obwk${v7(options).replace(/-/g, '')}`;
}
