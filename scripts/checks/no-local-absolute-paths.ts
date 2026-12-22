import { readFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { listFiles } from '../tooling/files.js';
import { repositoryRoot } from '../tooling/repository.js';

// Developer-home absolute paths (macOS /Users/<name>, Linux /home/<name>) must
// never be committed: they only exist on one machine and break every other
// checkout and CI. Resolve paths from repositoryRoot
// (scripts/tooling/repository.ts), import.meta.dirname, or os.homedir()
// instead; fixtures use environment-neutral stand-ins such as /workspace/...
const sourceRoots = ['cli', 'packages', 'services', 'scripts', 'dsh', 'desktop'].map((path) =>
  resolve(repositoryRoot, path),
);
const generatedDirectories = new Set([
  'build',
  'dist',
  'node_modules',
  'target',
  '.generated',
  '.svelte-kit',
  '.venv',
  '.vite',
  '.wrangler',
]);
// This check necessarily embeds the forbidden pattern itself; it is the only
// file allowed to contain the literal.
const thisFile = resolve(repositoryRoot, 'scripts/checks/no-local-absolute-paths.ts');

// An absolute developer-home path starts at the beginning of a path literal
// (right after a quote, bracket, or start of expression). It must NOT be flagged
// when `/home` or `/Users` is merely a later segment of a relative import, e.g.
// `.../product-modules/home/client/foo.ts`; the lookbehind excludes matches
// directly preceded by another path character.
const localHomePathPattern = /(?<![\w./-])(?:\/Users|\/home)\/[A-Za-z0-9._-]+/g;
const testFilePattern = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
// Reserved, clearly fictional home username that cross-platform path tests
// use as fixture data (e.g. /Users/test-user/.claude/...,
// /home/test-user/pi-demo). It is permitted only inside test files; a real
// developer username such as the machine owner's is never allowed anywhere.
const allowedFixtureHomes = new Set(['/Users/test-user', '/home/test-user']);

export interface LocalHomePathViolation {
  file: string;
  line: number;
  match: string;
  excerpt: string;
}

export function findLocalHomePathViolations(
  source: string,
  file: string,
): LocalHomePathViolation[] {
  const isTestFile = testFilePattern.test(file);
  const violations: LocalHomePathViolation[] = [];
  for (const [index, line] of source.split('\n').entries()) {
    for (const match of line.matchAll(localHomePathPattern)) {
      if (isTestFile && allowedFixtureHomes.has(match[0])) continue;
      violations.push({ file, line: index + 1, match: match[0], excerpt: line.trim() });
    }
  }
  return violations;
}

if (process.argv[1]?.endsWith('no-local-absolute-paths.ts')) {
  const violations: string[] = [];
  for (const root of sourceRoots) {
    const files = listFiles(root, {
      extensions: ['.js', '.jsx', '.ts', '.tsx'],
      excludeDirectory: (directory) =>
        directory.split(sep).some((segment) => generatedDirectories.has(segment)),
    });

    for (const file of files) {
      if (file === thisFile) continue;
      const source = readFileSync(file, 'utf8');
      for (const violation of findLocalHomePathViolations(source, file)) {
        violations.push(
          `${relative(repositoryRoot, file)}:${violation.line}: hardcoded local home path "${violation.match}": ${violation.excerpt}`,
        );
      }
    }
  }

  if (violations.length > 0) {
    console.error('Local absolute path check failed:');
    for (const violation of violations) console.error(`- ${violation}`);
    console.error(
      '\nResolve paths from repositoryRoot (scripts/tooling/repository.ts), import.meta.dirname, or os.homedir(); never hardcode a real /Users/<name> or /home/<name> path.',
    );
    process.exitCode = 1;
  } else {
    console.log('checked sources for hardcoded local home paths');
  }
}
