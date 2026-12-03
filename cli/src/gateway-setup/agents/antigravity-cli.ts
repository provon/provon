import { join } from 'node:path';
import { mergeJson, pathExists } from '../config-files.js';
import {
  AGY_GATEWAY_API_KEY_ENV,
  AGY_GATEWAY_MODELS_ENV,
  AGY_GATEWAY_URL_ENV,
  AGY_GATEWAY_WIRE_ENV,
  gatewayRootUrlFor,
} from '../gateway-endpoints.js';
import type { CodingAgent } from '../types.js';

/** Config dir: `~/.gemini/antigravity-cli`, shared by the Antigravity IDE and `agy`. */
function antigravityDir(home: string): string {
  return join(home, '.gemini', 'antigravity-cli');
}

/**
 * Antigravity CLI (`agy`) enterprise gateway mode. The CLI itself owns no
 * OpenAI-compatible provider file: it is repointed through four
 * `AGY_LLM_GATEWAY_*` environment variables and reads only the selected model
 * from `settings.json`. `modelProvider` must stay absent — setting it makes
 * agy demand a `GEMINI_API_KEY` that gateway mode never reads.
 *
 * The `openai` wire protocol sends a standard `Authorization: Bearer` header,
 * so the Provon project key authenticates unchanged. agy appends `/v1/...` to
 * the gateway URL itself, hence the root without a trailing `/v1`.
 */
export const antigravityCli: CodingAgent = {
  id: 'antigravity-cli',
  displayName: 'Antigravity CLI',

  async detect(ctx) {
    return pathExists(antigravityDir(ctx.home));
  },

  configPath(ctx) {
    return join(antigravityDir(ctx.home), 'settings.json');
  },

  buildPlan(ctx) {
    return {
      fileChanges: [
        {
          path: this.configPath(ctx),
          label: 'Antigravity CLI settings',
          format: 'json' as const,
          transform: (current) =>
            mergeJson(current, {
              model: ctx.defaultModel,
            }),
        },
      ],
      envExports: [
        { name: AGY_GATEWAY_URL_ENV, value: gatewayRootUrlFor(ctx.gatewayBaseUrl) },
        { name: AGY_GATEWAY_API_KEY_ENV, value: ctx.apiKey },
        { name: AGY_GATEWAY_WIRE_ENV, value: 'openai' },
        { name: AGY_GATEWAY_MODELS_ENV, value: ctx.defaultModel },
      ],
      notes: [
        `Open a new terminal so the AGY_LLM_GATEWAY_* variables are loaded, then run agy.`,
        'Gateway mode requires agy 1.2.15 or newer and no modelProvider key in settings.json.',
        'agy also calls an internal planner model; confirm that model is served through the Gateway.',
      ],
    };
  },
};
