import { join } from 'node:path';
import { mergeYaml, pathExists } from '../config-files.js';
import { PROVON_API_KEY_ENV, PROVIDER_ID } from '../gateway-endpoints.js';
import type { CodingAgent } from '../types.js';

/** Config dir: `$DSH_HOME` (DeepSeek Harness's own override) or `~/.dsh`. */
function dshDir(home: string, env: Record<string, string | undefined>): string {
  const dir = env['DSH_HOME'];
  return dir && dir.trim() ? dir : join(home, '.dsh');
}

/**
 * DeepSeek Harness (dsh) reads `settings.yaml`; its pi-ai LLM layer takes a
 * provider entry with an explicit base URL, an env-named credential, and a
 * model list that doubles as the in-session picker. `agent-default-model`
 * pins that provider as the startup default.
 */
export const deepseekHarness: CodingAgent = {
  id: 'deepseek-harness',
  displayName: 'DeepSeek Harness',

  async detect(ctx) {
    return pathExists(dshDir(ctx.home, ctx.env));
  },

  configPath(ctx) {
    return join(dshDir(ctx.home, ctx.env), 'settings.yaml');
  },

  buildPlan(ctx) {
    return {
      fileChanges: [
        {
          path: this.configPath(ctx),
          label: 'DeepSeek Harness settings',
          format: 'yaml' as const,
          transform: (current) =>
            mergeYaml(current, {
              'llm-pi-ai': {
                providers: {
                  [PROVIDER_ID]: {
                    baseURL: ctx.gatewayBaseUrl,
                    apiKeyEnv: PROVON_API_KEY_ENV,
                    models: [{ id: ctx.defaultModel }],
                  },
                },
              },
              'agent-default-model': {
                provider: PROVIDER_ID,
                model: ctx.defaultModel,
              },
            }),
        },
      ],
      envExports: [{ name: PROVON_API_KEY_ENV, value: ctx.apiKey }],
      notes: [
        `Open a new terminal so ${PROVON_API_KEY_ENV} is loaded, then run dsh.`,
        `The starter model is ${ctx.defaultModel}; add any Gateway model id under llm-pi-ai.providers.${PROVIDER_ID}.models.`,
      ],
    };
  },
};
