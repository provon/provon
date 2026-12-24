// Locate Kimi Code wire transcripts when a hook payload carries only the
// session id. Kimi stores each agent's journal at
// `<KIMI_CODE_HOME>/sessions/<workspace>/<session_id>/agents/<agent>/wire.jsonl`.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MAX_DEPTH = 4;
const MAX_DIRECTORIES = 2_000;

export function kimiSessionsRoot(): string {
  const configured = process.env.KIMI_CODE_HOME?.trim();
  const home =
    configured && path.isAbsolute(configured) ? configured : path.join(os.homedir(), '.kimi-code');
  return path.join(home, 'sessions');
}

export function findKimiWireFile(sessionId: string): string | null {
  if (!sessionId) return null;
  const root = kimiSessionsRoot();
  if (!fs.existsSync(root)) return null;
  const candidates = new Set([
    sessionId,
    sessionId.startsWith('session_') ? sessionId : `session_${sessionId}`,
  ]);
  let checked = 0;

  const wireInSessionDir = (sessionDir: string): string | null => {
    const main = path.join(sessionDir, 'agents', 'main', 'wire.jsonl');
    if (fs.existsSync(main)) return main;
    const agentsDir = path.join(sessionDir, 'agents');
    try {
      for (const entry of fs.readdirSync(agentsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const candidate = path.join(agentsDir, entry.name, 'wire.jsonl');
        if (fs.existsSync(candidate)) return candidate;
      }
    } catch {
      /* missing agents directory */
    }
    const direct = path.join(sessionDir, 'wire.jsonl');
    return fs.existsSync(direct) ? direct : null;
  };

  const walk = (directory: string, depth: number): string | null => {
    if (depth > MAX_DEPTH || checked >= MAX_DIRECTORIES) return null;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      checked += 1;
      if (checked >= MAX_DIRECTORIES) return null;
      const fullPath = path.join(directory, entry.name);
      if (candidates.has(entry.name)) {
        const found = wireInSessionDir(fullPath);
        if (found) return found;
      }
      const nested = walk(fullPath, depth + 1);
      if (nested) return nested;
    }
    return null;
  };

  return walk(root, 0);
}
