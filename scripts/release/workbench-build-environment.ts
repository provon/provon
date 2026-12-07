import type { ReleaseGraph, ResourcesFile } from './configuration.js';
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

/** Public Workbench build values, separate from API/server environment variables. */
export function workbenchBuildEnvironment(
  graph: ReleaseGraph,
  resources: ResourcesFile,
): Record<string, string> {
  const vars = resources.workerVars?.pages ?? {};
  return {
    PROVON_API_ORIGIN: resources.origins?.api ?? '',
    PROVON_BROWSER_API_ORIGIN: resources.origins?.api ?? '',
    PROVON_DASHBOARD_DEFAULT_TIME_RANGE:
      vars.PROVON_DASHBOARD_DEFAULT_TIME_RANGE ?? (graph.naming.profile === 'demo' ? 'all' : ''),
    // The notice carries optional public text only; demo credentials are conveyed
    // through PROVON_SIGN_IN_PREFILL and rendered directly in the sign-in inputs.
    PROVON_SIGN_IN_NOTICE: vars.PROVON_SIGN_IN_NOTICE ?? '',
    PROVON_SIGN_IN_PREFILL:
      vars.PROVON_SIGN_IN_PREFILL ??
      (graph.naming.profile === 'demo'
        ? JSON.stringify({ email: TEST_ACCOUNT_EMAIL, password: TEST_ACCOUNT_PASSWORD })
        : ''),
    // Empty by default so self-hosted and local builds never embed head tags.
    PROVON_HEAD_HTML: vars.PROVON_HEAD_HTML ?? '',
  };
}
