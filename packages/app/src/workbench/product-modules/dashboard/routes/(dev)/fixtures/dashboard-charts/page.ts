import { error, type Load } from '@sveltejs/kit';

export const ssr = false;
export const load: Load = () => {
  if (!import.meta.env.DEV) error(404, 'Not found');
  return {};
};
