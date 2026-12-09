import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'smol-toml';
import type { ReleaseGraph, WranglerToml } from './configuration.js';

/**
 * Public origins are deployment configuration and live in the tracked Wrangler
 * templates: Workers expose their first custom-domain route, the Pages site is
 * the Workbench URL declared by the API template. Resources carry coordinates
 * only, so there is no second origin list to drift out of sync.
 */

export const placeholder = (value: unknown): boolean =>
  typeof value !== 'string' ||
  !value.trim() ||
  /replace-with|placeholder|example\.com|\.test(?:[/:]|$)|<[^>]+>/.test(value);

/** Public HTTPS origin from the first plain custom-domain route. */
export function routeOrigin(routes: unknown): string {
  if (!Array.isArray(routes)) return '';
  for (const route of routes) {
    if (!route || typeof route !== 'object') continue;
    const { pattern, custom_domain: customDomain } = route as {
      pattern?: unknown;
      custom_domain?: unknown;
    };
    // Wildcard and path patterns have no single public origin.
    if (customDomain !== true || typeof pattern !== 'string') continue;
    if (/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d+)?$/i.test(pattern)) return `https://${pattern}`;
  }
  return '';
}

function template(root: string, graph: ReleaseGraph, id: string): WranglerToml | null {
  const component = graph.components.find((entry) => entry.id === id);
  if (!component?.configTemplate) return null;
  return parse(fs.readFileSync(path.join(root, component.configTemplate), 'utf8')) as WranglerToml;
}

export function componentOrigin(root: string, graph: ReleaseGraph, id: string): string {
  if (id === 'pages') {
    const configured = template(root, graph, 'api')?.vars?.PROVON_APP_URL;
    return placeholder(configured) ? '' : configured!;
  }
  return routeOrigin(template(root, graph, id)?.routes);
}
