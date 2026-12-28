/**
 * Memory library API client. Memories are project-scoped shared records
 * produced by extraction and team curation; this module mirrors the
 * `/v1/projects/:projectId/memories` routes in `@provon/api`.
 */
import type { MemoryKind, MemoryRecord, MemoryStatus } from '@provon/memory';
import type { ApiClient } from './client';

export type { MemoryKind, MemoryStatus, MemoryRecord };

export interface ListMemoriesParams {
  q?: string;
  kind?: MemoryKind;
  status?: MemoryStatus | 'all';
  limit?: number;
  offset?: number;
}

export interface MemoryListResponse {
  memories: MemoryRecord[];
}

export interface MemoryResponse {
  memory: MemoryRecord;
}

export interface CreateMemoryInput {
  kind: MemoryKind;
  content: string;
  title?: string | null;
}

export interface UpdateMemoryInput {
  kind?: MemoryKind;
  title?: string | null;
  content?: string;
  status?: MemoryStatus;
  pinned?: boolean;
}

/** The management endpoint caps a page at 200 rows. */
const MEMORY_PAGE_SIZE = 200;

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
      ...(params.offset ? { offset: params.offset } : {}),
    })
    .then((response) => response.memories);
}

/**
 * Load every memory matching the filter by paging through the 200-row cap.
 * The Workbench library filters and counts client-side, so a capped page would
 * silently under-count and hide older rows.
 */
export async function listAllMemories(
  client: ApiClient,
  params: Omit<ListMemoriesParams, 'limit' | 'offset'> = {},
): Promise<MemoryRecord[]> {
  const all: MemoryRecord[] = [];
  const seen = new Set<string>();
  for (let offset = 0; ; offset += MEMORY_PAGE_SIZE) {
    const page = await listMemories(client, { ...params, limit: MEMORY_PAGE_SIZE, offset });
    let fresh = 0;
    for (const memory of page) {
      if (seen.has(memory.id)) continue;
      seen.add(memory.id);
      all.push(memory);
      fresh += 1;
    }
    if (page.length < MEMORY_PAGE_SIZE || fresh === 0) break;
  }
  return all;
}

export function getMemory(client: ApiClient, memoryId: string): Promise<MemoryRecord> {
  return client
    .get<MemoryResponse>(`/memories/${encodeURIComponent(memoryId)}`)
    .then((response) => response.memory);
}

export function createMemory(client: ApiClient, input: CreateMemoryInput): Promise<MemoryRecord> {
  return client.post<MemoryResponse>('/memories', input).then((response) => response.memory);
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
