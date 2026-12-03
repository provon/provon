// Reporting credentials shared by the guard and trace hook install commands:
// resolved from the global CLI options plus the active auth profile, never from
// subcommand flags or PROVON_* environment variables.

import { readAuthProfile } from '../auth-store.js';
import type { CliRuntime, GlobalOptions } from '../cli-runtime.js';

export interface ReportingConfig {
  projectId: string;
  apiKey?: string;
  apiUrl?: string;
  otelUrl?: string;
}

export async function resolveReportingConfig(
  runtime: CliRuntime,
  global: GlobalOptions,
): Promise<ReportingConfig> {
  const { profile } = await readAuthProfile({ store: runtime.authStore, env: runtime.env });
  return {
    projectId: global.project ?? profile?.projectId ?? '',
    apiKey:
      global.apiKey ??
      (profile?.credential?.type === 'project_api_key' ? profile.credential.apiKey : undefined),
    apiUrl: profile?.apiUrl,
    otelUrl: profile?.otelUrl,
  };
}
