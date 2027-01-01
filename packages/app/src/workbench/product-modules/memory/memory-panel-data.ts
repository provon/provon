import type { ApiClient } from '$lib/api/client';
import { listAllMemories, type MemoryRecord } from '$lib/api/memories';

export interface MemoryPanelData {
  organizationId: string;
  memories: MemoryRecord[];
}

export async function loadMemoryPanelData(
  client: ApiClient,
  organization: { id: string },
): Promise<MemoryPanelData> {
  const memories = await listAllMemories(client);
  return { organizationId: organization.id, memories };
}
