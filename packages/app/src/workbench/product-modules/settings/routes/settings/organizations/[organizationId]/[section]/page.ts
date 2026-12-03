import { redirect } from '@sveltejs/kit';
import { settingsExtensionSections } from '$workbench/settings-extension';
import {
  defaultSettingsRoute,
  parseSettingsPath,
  settingsHref,
} from '../../../../../settings-route';
import type { Load } from '@sveltejs/kit';

export const load = (async ({ url }) => {
  if (
    !parseSettingsPath(
      url.pathname,
      settingsExtensionSections.map((section) => section.id),
    )
  ) {
    throw redirect(303, settingsHref(defaultSettingsRoute));
  }
  return {};
}) satisfies Load<Record<string, string>>;
