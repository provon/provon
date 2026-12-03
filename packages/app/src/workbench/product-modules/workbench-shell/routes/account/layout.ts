import { requirePageSession, type WorkbenchPageData } from '$lib/workspace/route-context';
import type { Load } from '@sveltejs/kit';

export const ssr = false;

export const load = (async ({ parent, url }) => {
  requirePageSession((await parent()) as WorkbenchPageData, url);
  return {};
}) satisfies Load<Record<string, string>>;
