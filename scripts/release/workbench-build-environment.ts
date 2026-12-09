import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'smol-toml';
import type { ReleaseGraph } from './configuration.js';
import { componentOrigin } from './origins.js';
import { TEST_ACCOUNT_EMAIL, TEST_ACCOUNT_PASSWORD } from '../seeds/demo/seed-data.js';

export function isWorkbenchBuildEnvironmentCurrent(
  recorded: Record<string, string> | undefined,
  expected: Record<string, string>,
): boolean {
  if (!recorded) return false;
  const keys = Object.keys(expected);
  return (
    Object.keys(recorded).length === keys.length &&
    keys.every((key) => recorded[key] === expected[key])
  );
}

function pagesTemplateVars(root: string, graph: ReleaseGraph): Record<string, string> {
  const component = graph.components.find((entry) => entry.kind === 'pages');
  if (!component?.configTemplate) return {};
  const template = parse(fs.readFileSync(path.join(root, component.configTemplate), 'utf8')) as {
    vars?: Record<string, string>;
  };
  return template.vars ?? {};
}

/**
 * Public Workbench build values, separate from API/server environment variables.
 * The versioned Workbench Wrangler template provides them; the API origin
 * derives from the API Worker's tracked custom-domain route.
 */
export function workbenchBuildEnvironment(
  root: string,
  graph: ReleaseGraph,
): Record<string, string> {
  const template = pagesTemplateVars(root, graph);
  // An empty template value falls through to the profile default.
  const configured = (key: string): string | undefined => {
    const value = template[key];
    return value ? value : undefined;
  };
  // The API bridge is deployment configuration only: an unconfigured origin must
  // stay empty so release rendering fails closed instead of falling back locally.
  const apiOrigin = componentOrigin(root, graph, 'api');
  return {
    PROVON_API_ORIGIN: apiOrigin,
    PROVON_BROWSER_API_ORIGIN: apiOrigin,
    PROVON_DASHBOARD_DEFAULT_TIME_RANGE:
      configured('PROVON_DASHBOARD_DEFAULT_TIME_RANGE') ??
      (graph.naming.profile === 'demo' ? 'all' : ''),
    // The notice carries optional public text only; demo credentials are conveyed
    // through PROVON_SIGN_IN_PREFILL and rendered directly in the sign-in inputs.
    PROVON_SIGN_IN_NOTICE: configured('PROVON_SIGN_IN_NOTICE') ?? '',
    PROVON_SIGN_IN_PREFILL:
      configured('PROVON_SIGN_IN_PREFILL') ??
      (graph.naming.profile === 'demo'
        ? JSON.stringify({ email: TEST_ACCOUNT_EMAIL, password: TEST_ACCOUNT_PASSWORD })
        : ''),
    // An empty template value keeps self-hosted and local builds free of head tags.
    PROVON_HEAD_HTML: configured('PROVON_HEAD_HTML') ?? '',
  };
}
