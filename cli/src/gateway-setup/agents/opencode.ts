import { isAbsolute, join } from 'node:path';
import { mergeJson, pathExists } from '../config-files.js';
import { PROVON_API_KEY_ENV, PROVIDER_ID } from '../gateway-endpoints.js';
import type { CodingAgent } from '../types.js';

/** Config: `~/.config/opencode/opencode.json`, honoring `$XDG_CONFIG_HOME`. */
function opencodeConfigPath(home: string, env: Record<string, string | undefined>): string {
  const xdg = env['XDG_CONFIG_HOME'];
  const base = xdg && isAbsolute(xdg) ? xdg : join(home, '.config');
  return join(base, 'opencode', 'opencode.json');
}

/**
 * OpenCode registers custom providers through the OpenAI-compatible AI SDK
 * package. The apiKey uses OpenCode's `{env:VAR}` reference, so the secret
 * stays in the shell environment rather than landing in opencode.json.
 * Model ids are `<provider>/<gateway-model-id>`, e.g. `provon/openai/gpt-4o-mini`.
 */
export const opencode: CodingAgent = {
  id: 'opencode',
  displayName: 'OpenCode',

  async detect(ctx) {
    return pathExists(opencodeConfigPath(ctx.home, ctx.env));
  },

  configPath(ctx) {
    return opencodeConfigPath(ctx.home, ctx.env);
  },

  buildPlan(ctx) {
    return {
      fileChanges: [
        {
          path: this.configPath(ctx),
          label: 'OpenCode config',
          format: 'json' as const,
          transform: (current) =>
            mergeJson(current, {
              provider: {
                [PROVIDER_ID]: {
                  npm: '@ai-sdk/openai-compatible',
                  name: 'Provon AI Gateway',
                  options: {
                    baseURL: ctx.gatewayBaseUrl,
                    apiKey: `{env:${PROVON_API_KEY_ENV}}`,
                  },
                },
              },
            }),
        },
      ],
      envExports: [{ name: PROVON_API_KEY_ENV, value: ctx.apiKey }],
      notes: [
        `Open a new terminal so ${PROVON_API_KEY_ENV} is loaded, then pick a model like ${PROVIDER_ID}/${ctx.defaultModel}.`,
      ],
    };
  },
};
