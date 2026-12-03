import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, relative, resolve, sep } from 'node:path';
import { repositoryRoot } from '../tooling/repository.js';

export interface ScriptLayoutIssue {
  kind: 'directory' | 'root-file' | 'extension' | 'script-entry';
  path: string;
  detail: string;
}

const allowedDirectories = new Set([
  'benchmarks',
  'checks',
  'cloudflare',
  'development',
  'evaluations',
  'gateway',
  'release',
  'seeds',
  'tooling',
]);
const allowedRootFiles = new Set(['README.md', 'tsconfig.json', 'vitest.config.ts']);

/**
 * File kinds recognized under `scripts/`. Workspace automation source, colocated
 * tests and TS config are unified on TypeScript (`.ts`); plain JavaScript source
 * (`.js` / `.mjs` / `.cjs`) is rejected here. The remaining kinds are data,
 * documentation and shell/template files rather than executable source:
 *  - `.json`             data and configuration payloads
 *  - `.md`               documentation
 *  - `.sh` / `.ps1` / `.cmd` shell wrappers and install templates
 *
 * There is no per-directory extension carve-out: a kind is legal everywhere
 * under `scripts/` or nowhere. Other implementation languages (for example
 * `.py` native helper scripts) are rejected outright; templates and
 * configuration/data files keep the kinds listed above. Product package-local
 * generator scripts and built JavaScript outputs live outside `scripts/` and
 * are not scanned here.
 */
const knownExtensions = new Set(['.ts', '.json', '.md', '.sh', '.ps1', '.cmd']);

/** Entry extensions a `package.json` script may point at: TS source or a JSON payload. */
const knownEntryExtensions = new Set(['.ts', '.json']);

export function evaluateScriptLayout(repoRoot: string): ScriptLayoutIssue[] {
  const scriptsRoot = resolve(repoRoot, 'scripts');
  const issues: ScriptLayoutIssue[] = [];
  if (!existsSync(scriptsRoot)) return issues;

  for (const entry of readdirSync(scriptsRoot, { withFileTypes: true })) {
    if (entry.isDirectory() && !allowedDirectories.has(entry.name)) {
      issues.push({
        kind: 'directory',
        path: `scripts/${entry.name}/`,
        detail: 'not an approved responsibility directory',
      });
    }
    if (entry.isFile() && !allowedRootFiles.has(entry.name)) {
      issues.push({
        kind: 'root-file',
        path: `scripts/${entry.name}`,
        detail: 'must live in a responsibility directory',
      });
    }
  }

  for (const file of listFiles(scriptsRoot)) {
    const relativePath = relative(scriptsRoot, file);
    if (relativePath.startsWith(`release${sep}templates`)) continue;

    const extension = extname(file);
    const supported = knownExtensions.has(extension);

    if (!supported) {
      issues.push({
        kind: 'extension',
        path: relative(repoRoot, file),
        detail: `uses unsupported extension ${extension}`,
      });
    }
  }

  const packageJsonPath = resolve(repoRoot, 'package.json');
  if (existsSync(packageJsonPath)) {
    const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as {
      scripts?: Record<string, string>;
    };
    for (const [name, command] of Object.entries(packageJson.scripts ?? {})) {
      for (const match of command.matchAll(/(?:^|\s)(scripts\/[A-Za-z0-9_./-]+)/g)) {
        const path = match[1]!;
        const resolved = resolve(repoRoot, path);
        // Directory positional arguments (for example a Vitest suite filter) are
        // not entrypoints; only file references are validated below.
        if (existsSync(resolved) && statSync(resolved).isDirectory()) continue;
        if (!existsSync(resolved)) {
          issues.push({
            kind: 'script-entry',
            path,
            detail: `package script ${name} references missing ${path}`,
          });
          continue;
        }
        if (!knownEntryExtensions.has(extname(path))) {
          issues.push({
            kind: 'script-entry',
            path,
            detail: `package script ${name} uses unsupported entry extension: ${path}`,
          });
        }
      }
    }
  }

  return issues;
}

function listFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? listFiles(path) : [path];
  });
}

if (process.argv[1]?.endsWith('script-layout.ts')) {
  const issues = evaluateScriptLayout(repositoryRoot);
  if (issues.length > 0) {
    console.error('Script layout check failed:');
    for (const issue of issues) console.error(`- ${issue.path} ${issue.detail}`);
    process.exitCode = 1;
  } else {
    console.log('Script layout check passed.');
  }
}
