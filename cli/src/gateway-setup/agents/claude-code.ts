import { join } from 'node:path';
import { mergeJson, pathExists } from '../config-files.js';
import type { CodingAgent } from '../types.js';

/** Config dir: `$CLAUDE_CONFIG_DIR` (Claude Code's own override) or `~/.claude`. */
function claudeDir(home: string, env: Record<string, string | undefined>): string {
  const dir = env['CLAUDE_CONFIG_DIR'];
  return dir && dir.trim() ? dir : join(home, '.claude');
}

/**
 * Claude Code reads env vars from the `env` object in `settings.json`.
 * It speaks the Anthropic Messages API: the SDK appends `/v1/messages` to
 * `ANTHROPIC_BASE_URL`, so the base has no trailing `/v1`. `ANTHROPIC_API_KEY`
 * must be emptied because it takes precedence over the bearer token.
 */
export const claudeCode: CodingAgent = {
  id: 'claude-code',
  displayName: 'Claude Code',

  async detect(ctx) {
    return pathExists(claudeDir(ctx.home, ctx.env));
  },

  configPath(ctx) {
    return join(claudeDir(ctx.home, ctx.env), 'settings.json');
  },

  buildPlan(ctx) {
    return {
      fileChanges: [
        {
          path: this.configPath(ctx),
          label: 'Claude Code settings',
          format: 'json' as const,
          mode: 0o600,
          transform: (current) =>
            mergeJson(current, {
              env: {
                ANTHROPIC_BASE_URL: ctx.anthropicBaseUrl,
                ANTHROPIC_AUTH_TOKEN: ctx.apiKey,
                ANTHROPIC_API_KEY: '',
              },
            }),
        },
      ],
      envExports: [],
      notes: ['Restart Claude Code to pick up the new settings.'],
    };
  },
};
