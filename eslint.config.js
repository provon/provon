// Flat ESLint config for the Provon monorepo.
//
// Key rule: @provon/telemetry-schema and the Cloudflare worker zone MUST NOT import
// Node-only modules (fs, path, node:*). Enforced via `no-restricted-imports`. Allowed
// Node zones (cli, node-server) get the restriction lifted. The sole Worker-zone
// exception is node:async_hooks (AsyncLocalStorage is native in workerd); see below.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const NODE_ONLY_PATTERNS = [
  'fs',
  'fs/*',
  'path',
  'path/*',
  'os',
  'child_process',
  'cluster',
  'worker_threads',
  'stream',
  'stream/*',
  'net',
  'dgram',
  'dns',
  'dns/*',
  'tls',
  'http',
  'https',
  'http2',
  'readline',
  'readline/*',
  'url',
  'vm',
  'zlib',
  'node:*',
];

const NODE_ONLY_MESSAGE =
  'Node-only import forbidden in runtime-agnostic package (must work on Cloudflare Workers).';
const nodeOnlyPathRules = NODE_ONLY_PATTERNS.map((name) => ({
  name,
  message: NODE_ONLY_MESSAGE,
}));

export default tseslint.config(
  {
    ignores: [
      'release/**',
      'desktop/release/**',
      '**/dist/**',
      '**/build/**',
      '**/bundle/**',
      '**/coverage/**',
      '**/node_modules/**',
      '**/.venv/**',
      '**/.generated/**',
      '**/generated/**',
      '**/.svelte-kit/**',
      '**/.vite/**',
      '**/.wrangler/**',
      '**/.provon/**',
      '**/.tmp/**',
      'packages/app/src/lib/components/ui/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        console: 'readonly',
        fetch: 'readonly',
        URL: 'readonly',
        Response: 'readonly',
        Request: 'readonly',
        Headers: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setImmediate: 'readonly',
        process: 'readonly',
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  {
    files: ['scripts/**/*.{js,cjs,mjs}', 'desktop/scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        AbortController: 'readonly',
        AbortSignal: 'readonly',
        Buffer: 'readonly',
        clearInterval: 'readonly',
        setInterval: 'readonly',
        structuredClone: 'readonly',
        URLSearchParams: 'readonly',
      },
    },
  },
  // Desktop shell pages run as classic browser scripts with a minimal DOM surface.
  {
    files: ['desktop/assets/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: {
        document: 'readonly',
        window: 'readonly',
        MutationObserver: 'readonly',
        navigator: 'readonly',
      },
    },
  },
  // The preload is a sandboxed CommonJS script bridged into Electron renderers.
  {
    files: ['desktop/assets/**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: {
        document: 'readonly',
        window: 'readonly',
        MutationObserver: 'readonly',
        navigator: 'readonly',
        require: 'readonly',
        module: 'readonly',
        exports: 'readonly',
      },
    },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
  {
    files: ['**/*.d.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
  // Runtime-agnostic schema package: block every Node-only import outright.
  {
    files: ['packages/telemetry-schema/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: nodeOnlyPathRules,
          patterns: [
            {
              group: ['node:*'],
              message: NODE_ONLY_MESSAGE,
            },
          ],
        },
      ],
    },
  },
  // Cloudflare Worker zone: block Node-only core modules, except for
  // node:async_hooks. AsyncLocalStorage is natively implemented in workerd
  // behind nodejs_compat (enabled in every wrangler config in this repo), has
  // no Web-standard equivalent for propagating per-request ExecutionContext
  // across runtime-agnostic call chains, and its storage snapshot is bound to
  // the request from compatibility date 2025-06-16 (the MCP worker pins
  // 2026-08-07). The narrow type surface lives in node-async-hooks.d.ts.
  {
    files: ['services/cloudflare/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: nodeOnlyPathRules.filter((rule) => rule.name !== 'node:*'),
          patterns: [
            {
              group: ['node:*', '!node:async_hooks'],
              message:
                'Node-only import forbidden in the Cloudflare Worker zone; only workerd-native subsystems available under nodejs_compat (currently node:async_hooks) may be imported.',
            },
          ],
        },
      ],
    },
  },
  // Allow Node APIs in CLI, services/node-server, and explicit Node-only core tooling.
  {
    files: [
      'cli/**/*.{ts,tsx}',
      'services/node-server/**/*.{ts,tsx}',
      'services/cloudflare/workbench/*.config.ts',
    ],
    rules: {
      'no-restricted-imports': 'off',
    },
  },
);
