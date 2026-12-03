import { redirect } from '@sveltejs/kit';
import { ApiClient } from '$lib/api/client';
import { verifyEmail } from '$lib/api/auth';
import { normalizeInternalAuthCallbackPath } from '@provon/auth/paths';
import { consumeVerificationIntentInBrowser } from '$lib/auth/verification-intent';
import type { Load } from '@sveltejs/kit';

export const load: Load<Record<string, string>> = async ({ fetch, params }) => {
  let verified: Awaited<ReturnType<typeof verifyEmail>>;
  try {
    verified = await verifyEmail(new ApiClient({ fetch }), params.token ?? '');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to verify email';
    throw redirect(303, `/login?error=${encodeURIComponent(message)}`);
  }

  const intent = consumeVerificationIntentInBrowser();
  const callbackUrl = normalizeInternalAuthCallbackPath(intent.callbackUrl) ?? '/';
  const search = new URLSearchParams({
    verified: '1',
    email: verified.email || intent.email || '',
  });
  if (callbackUrl !== '/') search.set('callbackUrl', callbackUrl);
  throw redirect(303, `/login?${search}`);
};
