import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'drizzle-kit';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const defaultDbUrl = `libsql:${resolve(repoRoot, '.provon/data/metering.db')}`;

function normalizeDbUrl(url: string): string {
  if (url.startsWith('libsql://')) return url;
  if (url.startsWith('libsql:')) {
    const path = url.slice('libsql:'.length);
    return `file:${isAbsolute(path) ? path : resolve(repoRoot, path)}`;
  }
  return url;
}

export default defineConfig({
  dialect: 'sqlite',
  schema: ['./dist/schema/usage-fact-aggregates.js', './dist/schema/usage-fact-receipts.js'],
  out: './drizzle',
  dbCredentials: {
    url: normalizeDbUrl(process.env.PROVON_METERING_DB_URL ?? defaultDbUrl),
  },
  migrations: {
    table: '__drizzle_migrations',
  },
  breakpoints: true,
  strict: true,
});
