import { join } from 'node:path';
import { mergeToml, pathExists } from '../config-files.js';
import { PROVON_API_KEY_ENV, PROVIDER_ID } from '../gateway-endpoints.js';
import type { CodingAgent } from '../types.js';

/** Config dir: `$CODEX_HOME` (Codex's own override) or `~/.codex`. */
function codexDir(home: string, env: Record<string, string | undefined>): string {
  const dir = env['CODEX_HOME'];
  return dir && dir.trim() ? dir : join(home, '.codex');
}

/**
 * Codex reads `config.toml`. A named model provider points at the Gateway's
 * OpenAI-compatible base URL and becomes the default via `model_provider`.
 * The key never lands in the TOML: `env_key` names a variable Codex reads at
 * runtime. `wire_api` is `responses` — current Codex builds require the
 * Responses API, and the Gateway serves `/v1/responses`.
 */
export const codex: CodingAgent = {
  id: 'codex',
  displayName: 'Codex',

  async detect(ctx) {
    return pathExists(codexDir(ctx.home, ctx.env));
  },

  configPath(ctx) {
    return join(codexDir(ctx.home, ctx.env), 'config.toml');
  },

  buildPlan(ctx) {
    return {
      fileChanges: [
        {
          path: this.configPath(ctx),
          label: 'Codex config',
          format: 'toml' as const,
          transform: (current) =>
            mergeToml(current, {
              model_provider: PROVIDER_ID,
              model_providers: {
                [PROVIDER_ID]: {
                  name: 'Provon AI Gateway',
                  base_url: ctx.gatewayBaseUrl,
                  env_key: PROVON_API_KEY_ENV,
                  wire_api: 'responses',
                },
              },
            }),
        },
      ],
      envExports: [{ name: PROVON_API_KEY_ENV, value: ctx.apiKey }],
      notes: [
        `Open a new terminal so ${PROVON_API_KEY_ENV} is loaded, then restart Codex.`,
        'Pick a provider-qualified model with --model or in config, e.g. --model openai/gpt-4o-mini.',
      ],
    };
  },
};
