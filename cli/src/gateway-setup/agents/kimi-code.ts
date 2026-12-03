import { join } from 'node:path';
import { mergeToml, pathExists } from '../config-files.js';
import { PROVON_API_KEY_ENV, PROVIDER_ID } from '../gateway-endpoints.js';
import type { CodingAgent } from '../types.js';

/** Config dir: `$KIMI_CODE_HOME` (Kimi Code's own override) or `~/.kimi-code`. */
function kimiCodeDir(home: string, env: Record<string, string | undefined>): string {
  const dir = env['KIMI_CODE_HOME'];
  return dir && dir.trim() ? dir : join(home, '.kimi-code');
}

/**
 * Kimi Code requires a context window on every model alias. The value only
 * drives the client's own compaction and context-overflow checks; it is not a
 * Gateway constraint, so a conservative cross-model floor is used.
 */
const MODEL_ALIAS_CONTEXT_SIZE = 128000;

/**
 * Kimi Code CLI reads TOML from `config.toml`. A provider entry points an
 * OpenAI chat-completions provider at the Gateway with an env-named key; a
 * model alias maps the starter model id onto that provider and
 * `default_model` selects the alias, so the wire model id stays verbatim.
 */
export const kimiCode: CodingAgent = {
  id: 'kimi-code',
  displayName: 'Kimi Code',

  async detect(ctx) {
    return pathExists(kimiCodeDir(ctx.home, ctx.env));
  },

  configPath(ctx) {
    return join(kimiCodeDir(ctx.home, ctx.env), 'config.toml');
  },

  buildPlan(ctx) {
    return {
      fileChanges: [
        {
          path: this.configPath(ctx),
          label: 'Kimi Code config',
          format: 'toml' as const,
          transform: (current) =>
            mergeToml(current, {
              default_model: ctx.defaultModel,
              providers: {
                [PROVIDER_ID]: {
                  type: 'openai',
                  base_url: ctx.gatewayBaseUrl,
                  api_key_env: PROVON_API_KEY_ENV,
                },
              },
              models: {
                [ctx.defaultModel]: {
                  provider: PROVIDER_ID,
                  model: ctx.defaultModel,
                  max_context_size: MODEL_ALIAS_CONTEXT_SIZE,
                },
              },
            }),
        },
      ],
      envExports: [{ name: PROVON_API_KEY_ENV, value: ctx.apiKey }],
      notes: [
        `Open a new terminal so ${PROVON_API_KEY_ENV} is loaded, then restart Kimi Code.`,
        `The starter model is ${ctx.defaultModel}; add any Gateway model id as another alias under models.`,
      ],
    };
  },
};
