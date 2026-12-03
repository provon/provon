import { redirect } from '@sveltejs/kit';
import {
  defaultSettingsRoute,
  parseSettingsPath,
  settingsHref,
} from '../../../../../settings-route';
import type { Load } from '@sveltejs/kit';

export const load = (async ({ url }) => {
  if (!parseSettingsPath(url.pathname)) {
    throw redirect(303, settingsHref(defaultSettingsRoute));
  }
  return {};
}) satisfies Load<Record<string, string>>;
