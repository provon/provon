import { error, redirect } from '@sveltejs/kit';
import { workbenchHostCapabilities } from '$workbench/host';
import {
  defaultSettingsRoute,
  parseSettingsPath,
  settingsHref,
} from '../../../../../settings-route';
import type { Load } from '@sveltejs/kit';

export const load = (async ({ url }) => {
  const route = parseSettingsPath(url.pathname);
  if (!route) {
    throw redirect(303, settingsHref(defaultSettingsRoute));
  }
  // Hosts that ship without the MCP capability must not expose the management
  // section even by direct URL.
  if (route.scope === 'project' && route.section === 'mcp' && !workbenchHostCapabilities.mcp) {
    throw error(404, 'Not found');
  }
  return {};
}) satisfies Load<Record<string, string>>;
