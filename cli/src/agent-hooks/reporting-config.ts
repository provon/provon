// Project credentials shared by the guard and trace hook install commands.
// Resolution follows the same order as API commands: flags, then PROVON_*
// environment variables, then the active local profile.

import { readAuthProfile } from '../auth-store.js';
import { optionalString } from '../parsing.js';
import type { CliRuntime, GlobalOptions } from '../cli-runtime.js';

export interface ReportingConfig {
  /** Installation metadata used by the local connection manager. */
  organizationId?: string;
  apiKey?: string;
  apiUrl?: string;
  otelUrl?: string;
}

export async function resolveReportingConfig(
  runtime: CliRuntime,
  global: GlobalOptions,
): Promise<ReportingConfig> {
  const { profile } = await readAuthProfile({
    store: runtime.authStore,
    env: runtime.env,
    profile: global.profile,
  });
  const organizationId =
    optionalString(global.org) ??
    optionalString(runtime.env['PROVON_ORG_ID']) ??
    profile?.organizationId;
  return {
    organizationId,
    apiKey:
      optionalString(global.apiKey) ??
      optionalString(runtime.env['PROVON_API_KEY']) ??
      (profile?.credential?.type === 'project_api_key' ? profile.credential.apiKey : undefined),
    apiUrl: optionalString(runtime.env['PROVON_API_URL']) ?? profile?.apiUrl,
    otelUrl: optionalString(runtime.env['PROVON_OTEL_URL']) ?? profile?.otelUrl,
  };
}
