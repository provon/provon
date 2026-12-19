/**
 * Memory library API client. Memories are project-scoped derived records
 * produced by rule-driven extraction; this module mirrors the
 * `/v1/projects/:projectId/memories` routes in `@provon/api`.
 */
import type { MemoryKind, MemoryRecord, MemoryStatus } from '@provon/memory';
import type { ApiClient } from './client';

export type { MemoryKind, MemoryRecord, MemoryStatus };

export interface ListMemoriesParams {
  q?: string;
  kind?: MemoryKind;
  status?: MemoryStatus;
  limit?: number;
}

export interface MemoryListResponse {
  memories: MemoryRecord[];
}

export interface MemoryResponse {
  memory: MemoryRecord;
}

export interface MemoryContextResponse {
  memories: MemoryRecord[];
  context: string | null;
}

export interface UpdateMemoryInput {
  title?: string | null;
  content?: string;
  status?: MemoryStatus;
}

export function listMemories(
  client: ApiClient,
  params: ListMemoriesParams = {},
): Promise<MemoryRecord[]> {
  return client
    .get<MemoryListResponse>('/memories', {
      ...(params.q?.trim() ? { q: params.q.trim() } : {}),
      ...(params.kind ? { kind: params.kind } : {}),
      ...(params.status ? { status: params.status } : {}),
      ...(params.limit ? { limit: params.limit } : {}),
    })
    .then((response) => response.memories);
}

export function getMemory(client: ApiClient, memoryId: string): Promise<MemoryRecord> {
  return client
    .get<MemoryResponse>(`/memories/${encodeURIComponent(memoryId)}`)
    .then((response) => response.memory);
}

export function updateMemory(
  client: ApiClient,
  memoryId: string,
  patch: UpdateMemoryInput,
): Promise<MemoryRecord> {
  return client
    .patch<MemoryResponse>(`/memories/${encodeURIComponent(memoryId)}`, patch)
    .then((response) => response.memory);
}

export function deleteMemory(client: ApiClient, memoryId: string): Promise<void> {
  return client
    .delete<{ deleted: boolean }>(`/memories/${encodeURIComponent(memoryId)}`)
    .then(() => undefined);
}
