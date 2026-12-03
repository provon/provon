import { redirect } from '@sveltejs/kit';
import { normalizeInternalAuthCallbackPath } from '@provon/auth/paths';
import { createAuthPageLoad } from '../../auth-page';
import type { Load } from '@sveltejs/kit';

const loadAuthPage = createAuthPageLoad('sign-up');

export const load: Load<Record<string, string>> = async (event) => {
  const { session } = await event.parent();
  const callbackUrl =
    normalizeInternalAuthCallbackPath(event.url.searchParams.get('callbackUrl')) ?? '/';
  if (session?.user?.id) throw redirect(303, callbackUrl);
  return loadAuthPage(event);
};
