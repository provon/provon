import { join } from 'node:path';
import { mergeJson, pathExists } from '../config-files.js';
import { PROVON_API_KEY_ENV, PROVIDER_ID } from '../gateway-endpoints.js';
import type { CodingAgent } from '../types.js';

/** Agent dir: `$PI_CODING_AGENT_DIR` (Pi's own override) or `~/.pi/agent`. */
function piAgentDir(home: string, env: Record<string, string | undefined>): string {
  const dir = env['PI_CODING_AGENT_DIR'];
  return dir && dir.trim() ? dir : join(home, '.pi', 'agent');
}

/**
 * Pi registers OpenAI-compatible endpoints in `models.json`. The credential
 * uses Pi's `$ENV_VAR` interpolation, so the secret stays in the shell
 * environment and nothing secret is written to disk.
 */
export const pi: CodingAgent = {
  id: 'pi',
  displayName: 'Pi',

  async detect(ctx) {
    const override = ctx.env['PI_CODING_AGENT_DIR'];
    const globalDir = override && override.trim() ? override : join(ctx.home, '.pi');
    return pathExists(globalDir) || pathExists(piAgentDir(ctx.home, ctx.env));
  },

  configPath(ctx) {
    return join(piAgentDir(ctx.home, ctx.env), 'models.json');
  },

  buildPlan(ctx) {
    return {
      fileChanges: [
        {
          path: this.configPath(ctx),
          label: 'Pi models',
          format: 'json' as const,
          transform: (current) =>
            mergeJson(current, {
              providers: {
                [PROVIDER_ID]: {
                  baseUrl: ctx.gatewayBaseUrl,
                  api: 'openai-completions',
                  apiKey: `$${PROVON_API_KEY_ENV}`,
                },
              },
            }),
        },
      ],
      envExports: [{ name: PROVON_API_KEY_ENV, value: ctx.apiKey }],
      notes: [
        `Open a new terminal so ${PROVON_API_KEY_ENV} is loaded, then pick a model with /model (ids are ${PROVIDER_ID}/<gateway-model-id>).`,
      ],
    };
  },
};
