import fs from 'node:fs';
import path from 'node:path';
import type { AgentCommandDiscovery } from '@provon/agent-catalog';

export function executableFile(file: string): boolean {
  try {
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findAgentCommand(
  command: AgentCommandDiscovery,
  platform: NodeJS.Platform,
  home: string,
  env: NodeJS.ProcessEnv,
): string | null {
  const extensions = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  const inherited = (env.PATH ?? env.Path ?? '').split(path.delimiter);
  const knownBins =
    platform === 'darwin'
      ? [path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin']
      : platform === 'linux'
        ? [path.join(home, '.local', 'bin'), '/usr/local/bin']
        : [];
  const bins = new Set([...inherited, ...knownBins].filter((dir) => path.isAbsolute(dir)));
  for (const directory of bins) {
    for (const extension of extensions) {
      const executable = path.join(directory, `${command.name}${extension}`);
      if (executableFile(executable)) return executable;
    }
  }
  for (const location of command.defaultLocations ?? []) {
    if (location.platform !== platform) continue;
    const root =
      location.base === 'home' ? home : location.base === 'localAppData' ? env.LOCALAPPDATA : '';
    const pattern =
      location.base === 'absolute' ? location.path : root ? path.join(root, location.path) : '';
    if (!pattern || !path.isAbsolute(pattern)) continue;
    const matches = expandLocationPattern(pattern)
      .filter(executableFile)
      .map((file) => ({ file, mtimeMs: modificationTimeMs(file) }))
      .sort((left, right) => right.mtimeMs - left.mtimeMs);
    if (matches.length > 0) return matches[0]!.file;
  }
  return null;
}

/**
 * Expands `*` segments in a vendor location pattern (for example a versioned
 * app-managed CLI cache) and returns matching paths. Fixed paths pass through.
 */
function expandLocationPattern(pattern: string): string[] {
  if (!pattern.includes('*')) return [pattern];
  const { root } = path.parse(pattern);
  let candidates = [root];
  for (const segment of pattern.slice(root.length).split(/[\\/]+/)) {
    if (!segment) continue;
    const next: string[] = [];
    if (!segment.includes('*')) {
      for (const candidate of candidates) next.push(path.join(candidate, segment));
    } else {
      const matcher = new RegExp(`^${segment.split('*').map(escapeRegExp).join('.*')}$`);
      for (const candidate of candidates) {
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(candidate, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const entry of entries) {
          if (matcher.test(entry.name)) next.push(path.join(candidate, entry.name));
        }
      }
    }
    candidates = next;
  }
  return candidates;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function modificationTimeMs(file: string): number {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}
