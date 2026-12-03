import { redirect } from '@sveltejs/kit';
import { signInRedirectUrl } from '$lib/workspace/route-context';
import type { Load } from '@sveltejs/kit';

export const load: Load<Record<string, string>> = async ({ parent, params, url }) => {
  const { session } = await parent();
  const user = session?.user;
  if (!user?.id) throw redirect(303, signInRedirectUrl(url));
  return {
    token: params.token ?? '',
    email: user.email,
  };
};
