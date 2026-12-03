import { get } from 'svelte/store';
import { activeProjectId } from '$lib/workspace/state';
import { ApiClient } from './client';

/**
 * Default browser-side ApiClient. The active project id is resolved lazily
 * from the workspace store on each request. SSR call sites must explicitly
 * build a per-request client via `new ApiClient({ fetch }).withProject(id)`.
 */
export const apiClient = new ApiClient({
  projectId: () => {
    const value = get(activeProjectId);
    return value && value.length > 0 ? value : undefined;
  },
});
