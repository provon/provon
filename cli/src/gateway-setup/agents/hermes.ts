import { join } from 'node:path';
import { mergeYaml, pathExists } from '../config-files.js';
import { PROVON_API_KEY_ENV, PROVIDER_ID } from '../gateway-endpoints.js';
import type { CodingAgent } from '../types.js';

/**
 * Hermes reads providers from `~/.hermes/config.yaml`. `key_env` keeps the
 * credential in the shell environment and `discover_models` fills its picker
 * from the Gateway's model catalog.
 */
export const hermes: CodingAgent = {
  id: 'hermes',
  displayName: 'Hermes',

  async detect(ctx) {
    return pathExists(join(ctx.home, '.hermes'));
  },

  configPath(ctx) {
    return join(ctx.home, '.hermes', 'config.yaml');
  },

  buildPlan(ctx) {
    return {
      fileChanges: [
        {
          path: this.configPath(ctx),
          label: 'Hermes config',
          format: 'yaml' as const,
          transform: (current) =>
            mergeYaml(current, {
              providers: {
                [PROVIDER_ID]: {
                  api: ctx.gatewayBaseUrl,
                  key_env: PROVON_API_KEY_ENV,
                  transport: 'chat_completions',
                  discover_models: true,
                },
              },
              model: {
                provider: `custom:${PROVIDER_ID}`,
                default: ctx.defaultModel,
              },
            }),
        },
      ],
      envExports: [{ name: PROVON_API_KEY_ENV, value: ctx.apiKey }],
      notes: [
        `Open a new terminal so ${PROVON_API_KEY_ENV} is loaded, then start Hermes.`,
        `Switch models in session with /model custom:${PROVIDER_ID}:<gateway-model-id>.`,
      ],
    };
  },
};
