import { redirect } from '@sveltejs/kit';
import type { Load } from '@sveltejs/kit';

/**
 * Routing configuration now lives in the Models page toolbar (RoutingControl popover).
 * Keep this route as a permanent redirect so bookmarks and deep links continue to work.
 */
export const load = (async ({ parent }) => {
  const { projectSlug } = (await parent()) as { projectSlug: string };
  throw redirect(308, `/projects/${encodeURIComponent(projectSlug)}/models?panel=routing`);
}) satisfies Load<Record<string, string>>;
