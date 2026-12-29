import type { ApiClient } from '$lib/api/client';
import { listAllMemories, type MemoryRecord } from '$lib/api/memories';

export interface MemoryPanelData {
  projectId: string;
  memories: MemoryRecord[];
}

export async function loadMemoryPanelData(
  client: ApiClient,
  project: { id: string },
): Promise<MemoryPanelData> {
  const memories = await listAllMemories(client);
  return { projectId: project.id, memories };
}
