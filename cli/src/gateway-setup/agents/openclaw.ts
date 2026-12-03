import { join } from 'node:path';
import { mergeJson, pathExists } from '../config-files.js';
import { PROVON_API_KEY_ENV, PROVIDER_ID } from '../gateway-endpoints.js';
import type { CodingAgent } from '../types.js';

/**
 * OpenClaw reads providers from `~/.openclaw/openclaw.json`. The apiKey field
 * takes an `${ENV_VAR}` reference OpenClaw resolves itself, and only declared
 * models are routable, so a starter model is included.
 */
export const openclaw: CodingAgent = {
  id: 'openclaw',
  displayName: 'OpenClaw',

  async detect(ctx) {
    return pathExists(join(ctx.home, '.openclaw'));
  },

  configPath(ctx) {
    return join(ctx.home, '.openclaw', 'openclaw.json');
  },

  buildPlan(ctx) {
    return {
      fileChanges: [
        {
          path: this.configPath(ctx),
          label: 'OpenClaw config',
          format: 'json' as const,
          transform: (current) =>
            mergeJson(current, {
              models: {
                providers: {
                  [PROVIDER_ID]: {
                    baseUrl: ctx.gatewayBaseUrl,
                    apiKey: `\${${PROVON_API_KEY_ENV}}`,
                    api: 'openai-completions',
                    models: [{ id: ctx.defaultModel, name: ctx.defaultModel }],
                  },
                },
              },
              agents: {
                defaults: {
                  model: {
                    primary: `${PROVIDER_ID}/${ctx.defaultModel}`,
                  },
                },
              },
            }),
        },
      ],
      envExports: [{ name: PROVON_API_KEY_ENV, value: ctx.apiKey }],
      notes: [
        `Open a new terminal so ${PROVON_API_KEY_ENV} is loaded, then restart the OpenClaw gateway process.`,
        `The starter model is ${ctx.defaultModel}; add any Gateway model id under models.providers.${PROVIDER_ID}.models.`,
      ],
    };
  },
};
