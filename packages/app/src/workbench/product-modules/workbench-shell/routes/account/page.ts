import { redirect } from '@sveltejs/kit';
import type { Load } from '@sveltejs/kit';

export const load = (async ({ parent }) => {
  await parent();
  throw redirect(303, '/settings/account/profile');
}) satisfies Load<Record<string, string>>;
