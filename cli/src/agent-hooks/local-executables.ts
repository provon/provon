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
    const root = location.base === 'home' ? home : env.LOCALAPPDATA;
    const executable =
      location.base === 'absolute' ? location.path : root ? path.join(root, location.path) : '';
    if (path.isAbsolute(executable) && executableFile(executable)) return executable;
  }
  return null;
}
