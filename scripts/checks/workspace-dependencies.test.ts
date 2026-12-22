import { describe, expect, it } from 'vitest';
import { extractProvonImports } from './workspace-dependencies.js';

const backtick = String.fromCharCode(96);

describe('extractProvonImports', () => {
  it('keeps a real import caught between two backtick-containing regexes', () => {
    // Regression for the text-based stripTemplateLiterals: the backtick inside
    // the first regex character class was read as a template opener and the one
    // in the next regex as its closer, so everything between them — including a
    // real import — was dropped before scanning. Mirrors the desync triggered by
    // packages/api/src/http/hono/server-timing.ts (backticks at lines 22/29).
    const source = [
      `const TOKEN_NAME = /^[A-Za-z0-9!#$%&'*+\\-.^_${backtick}|~]+$/;`,
      `import { listKeys } from '@provon/gateway/providers/keys';`,
      `const normalizeName = (name: string) =>`,
      `  name.trim().replace(/[^A-Za-z0-9!#$%&'*+\\-.^_${backtick}|~]/g, '_');`,
    ].join('\n');

    expect([
      ...extractProvonImports(source, 'packages/api/src/http/hono/server-timing.ts'),
    ]).toEqual(['@provon/gateway']);
  });

  it('ignores @provon specifiers embedded in template-literal code samples', () => {
    const source = [
      'const snippet = `',
      "import { Provon } from '@provon/sdk';",
      'const decision = await provon.evaluateToolCall({ name: "x" });',
      '`;',
    ].join('\n');

    expect(extractProvonImports(source, 'packages/app/src/example-snippets.ts')).toEqual(new Set());
  });

  it('collects every real import/export/require form and normalizes subpaths', () => {
    const source = `
import defaultExport from '@provon/api';
import '@provon/auth';
export { thing } from '@provon/gateway/providers/keys';
const lazy = await import('@provon/observability/telemetry');
const sync = require('@provon/meta-store');
`;

    expect([...extractProvonImports(source, 'packages/x/src/index.ts')].sort()).toEqual([
      '@provon/api',
      '@provon/auth',
      '@provon/gateway',
      '@provon/meta-store',
      '@provon/observability',
    ]);
  });

  it('counts import.meta.resolve as a dependency edge', () => {
    const source = `
const manifest = new URL('../package.json', import.meta.resolve('@provon/cli'));
`;

    expect([...extractProvonImports(source, 'desktop/scripts/prepare-cli.mjs')]).toEqual([
      '@provon/cli',
    ]);
  });

  it('ignores specifiers in comments', () => {
    const source = `
// import nope from '@provon/telemetry-schema';
/* export { x } from '@provon/diagnostics'; */
const note = 'see @provon/guardrails docs';
`;

    expect(extractProvonImports(source, 'packages/x/src/comment.ts')).toEqual(new Set());
  });

  it('reads imports from Svelte script blocks but not markup prose', () => {
    const source = `<script lang="ts">
  import { panel } from '@provon/app';
  const sample = \`import { fake } from '@provon/sdk';\`;
</script>

<div>
  <!-- import { htmlComment } from '@provon/mcp' -->
  <p>{'import { markup } from "@provon/cli"'}</p>
</div>`;

    expect([...extractProvonImports(source, 'packages/app/src/Widget.svelte')]).toEqual([
      '@provon/app',
    ]);
  });
});
