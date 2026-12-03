import { requirePageOrganization, type WorkbenchPageData } from '$lib/workspace/route-context';
import type { Load } from '@sveltejs/kit';

export const ssr = false;

export const load = (async ({ params, parent, url }) => {
  const { organizationId, organizationSlug } = requirePageOrganization(
    (await parent()) as WorkbenchPageData,
    url,
    params.organizationId,
  );
  return { organizationId, organizationSlug };
}) satisfies Load<Record<string, string>>;
