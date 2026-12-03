import { error } from '@sveltejs/kit';
import { ApiClient } from '$lib/api/client';
import { getFinding } from '$lib/api/diagnostics';
import { listProjectConnectors } from '$lib/api/project-connectors';
import { ApiError } from '$lib/api/errors';
import type { Load } from '@sveltejs/kit';

export const load = (async ({ params, parent, depends, fetch }) => {
  depends('provon:diagnostics');

  const { projectId, projectSlug } = (await parent()) as {
    projectId: string;
    projectSlug: string;
  };
  const client = new ApiClient({ fetch }).withProject(projectId);

  const [finding, connectors] = await Promise.all([
    getFinding(client, params.findingId).catch((cause: unknown) => {
      if (cause instanceof ApiError && cause.status === 404) {
        error(404, 'Finding not found');
      }
      throw cause;
    }),
    listProjectConnectors(client).catch(() => []),
  ]);

  return {
    projectId,
    projectSlug,
    finding,
    connectors,
    scrollMode: 'contained' as const,
  };
}) satisfies Load<Record<string, string>>;
