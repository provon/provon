import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'drizzle-kit';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const defaultDbUrl = `libsql:${resolve(repoRoot, '.provon/data/meta.db')}`;

function normalizeMetaDbUrl(url: string): string {
  if (url.startsWith('libsql://')) return url;
  if (url.startsWith('libsql:')) {
    const path = url.slice('libsql:'.length);
    return `file:${isAbsolute(path) ? path : resolve(repoRoot, path)}`;
  }
  return url;
}

export default defineConfig({
  dialect: 'sqlite',
  schema: [
    './dist/schema/background-coordinator.js',
    './dist/schema/tasks.js',
    './dist/schema/questions.js',
    './dist/schema/tenancy.js',
    './dist/schema/auth.js',
    './dist/schema/connectors.js',
    './dist/schema/project-gateway-settings.js',
    './dist/schema/project-mcp-gateway-settings.js',
    './dist/schema/check-backfills.js',
    './dist/schema/findings.js',
    './dist/schema/finding-conversations.js',
    './dist/schema/finding-observation-relations.js',
    './dist/schema/finding-review-history.js',
    './dist/schema/finding-work-items.js',
    './dist/schema/rules.js',
    './dist/schema/memory.js',
    './dist/schema/observability.js',
    './dist/schema/gateway-usage-limits.js',
    './dist/schema/gateway-provider-keys.js',
    './dist/schema/model-pricing.js',
    './dist/schema/playground.js',
    './dist/schema/mcp.js',
    './dist/schema/webhooks.js',
  ],
  out: './drizzle',
  dbCredentials: {
    url: normalizeMetaDbUrl(process.env.PROVON_META_DB_URL ?? defaultDbUrl),
  },
  migrations: {
    table: '__drizzle_migrations',
  },
  breakpoints: true,
  strict: true,
});
