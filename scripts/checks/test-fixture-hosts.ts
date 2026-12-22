import { readFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { listFiles } from '../tooling/files.js';
import { repositoryRoot } from '../tooling/repository.js';

const productionWorkbenchOrigin = ['https://app', 'provon.dev'].join('.');
const sourceRoots = ['cli', 'packages', 'services', 'dsh', 'desktop'].map((path) =>
  resolve(repositoryRoot, path),
);
const generatedDirectories = new Set([
  'build',
  'dist',
  'node_modules',
  '.generated',
  '.svelte-kit',
  '.wrangler',
]);
const violations: string[] = [];

for (const root of sourceRoots) {
  const testFiles = listFiles(root, {
    extensions: ['.js', '.jsx', '.ts', '.tsx'],
    excludeDirectory: (directory) =>
      directory.split(sep).some((segment) => generatedDirectories.has(segment)),
  }).filter((file) => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file));

  for (const file of testFiles) {
    const source = readFileSync(file, 'utf8');
    if (!source.includes(productionWorkbenchOrigin)) continue;
    violations.push(
      `${relative(repositoryRoot, file)}: use a reserved .test origin instead of ${productionWorkbenchOrigin}`,
    );
  }
}

if (violations.length > 0) {
  console.error('Test fixture host check failed:');
  for (const violation of violations) console.error(`- ${violation}`);
  process.exitCode = 1;
} else {
  console.log('checked test fixtures for production Workbench URL coupling');
}
