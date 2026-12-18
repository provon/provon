// Locate Pi session JSONL files when an event payload does not provide an
// explicit sessionFile. Current Pi layouts nest files under an encoded cwd
// directory; older layouts may place `<sessionId>.jsonl` directly in sessions.

import fs from 'node:fs';
import path from 'node:path';

const MAX_DEPTH = 4;
const MAX_FILES = 20_000;

export function findPiSessionFile(sessionsRoot: string, sessionId: string): string | null {
  if (!sessionId || !fs.existsSync(sessionsRoot)) return null;
  const exactName = `${sessionId}.jsonl`;
  const suffix = `_${sessionId}.jsonl`;
  let checkedFiles = 0;

  const walk = (directory: string, depth: number): string | null => {
    if (depth > MAX_DEPTH || checkedFiles >= MAX_FILES) return null;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return null;
    }

    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        const found = walk(fullPath, depth + 1);
        if (found) return found;
      } else if (entry.isFile()) {
        checkedFiles += 1;
        if (entry.name === exactName || entry.name.endsWith(suffix)) return fullPath;
      }
    }
    return null;
  };

  return walk(sessionsRoot, 0);
}
