import type { Load } from '@sveltejs/kit';

export const load: Load<Record<string, string>> = async ({ params }) => ({
  token: params.token ?? '',
});
