import { readFileSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';

export interface PnpmInvocation {
  command: string;
  argsPrefix: string[];
  label: string;
}

export function pnpmInvocation(repoRoot: string): PnpmInvocation {
  const npmExecPath = process.env.npm_execpath;
  if (isPnpmExecPath(npmExecPath)) {
    const isJavaScriptEntrypoint = ['.js', '.cjs', '.mjs'].includes(extname(npmExecPath));
    return {
      command: isJavaScriptEntrypoint ? process.execPath : npmExecPath,
      argsPrefix: isJavaScriptEntrypoint ? [npmExecPath] : [],
      label: 'pnpm',
    };
  }

  const version = packageManagerPnpmVersion(repoRoot);
  return {
    command: 'npx',
    argsPrefix: [`pnpm@${version}`],
    label: `npx pnpm@${version}`,
  };
}

export function pnpmCommandLine(repoRoot: string, args: readonly string[]): string {
  const invocation = pnpmInvocation(repoRoot);
  return [invocation.label, ...args].join(' ');
}

function isPnpmExecPath(value: string | undefined): value is string {
  if (!value) return false;
  const normalized = value.replace(/\\/g, '/');
  return basename(normalized).startsWith('pnpm') || normalized.includes('/pnpm/');
}

function packageManagerPnpmVersion(repoRoot: string): string {
  const packageJson = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as {
    packageManager?: unknown;
  };
  const packageManager = packageJson.packageManager;
  if (typeof packageManager !== 'string') return 'latest';
  const match = /^pnpm@(.+)$/.exec(packageManager);
  return match?.[1] ?? 'latest';
}
