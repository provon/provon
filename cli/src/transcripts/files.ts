import { readdir, readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';

export interface AgentTranscriptFile {
  path: string;
  size: number;
  mtimeMs: number;
}

export interface ReadTranscriptFileOptions {
  nowMs?: number;
  incompleteWriteQuietMs?: number;
}

const DEFAULT_INCOMPLETE_WRITE_QUIET_MS = 2_000;

export async function discoverAgentTranscriptFiles(
  rootPath: string,
): Promise<AgentTranscriptFile[]> {
  const root = resolve(rootPath);
  const out: AgentTranscriptFile[] = [];
  await collectTranscriptFiles(root, out);
  out.sort((a, b) => a.path.localeCompare(b.path));
  return out;
}

export async function readTranscriptFileText(
  file: AgentTranscriptFile,
  options: ReadTranscriptFileOptions = {},
): Promise<string> {
  const raw = await readFile(file.path, 'utf8');
  if (!file.path.toLowerCase().endsWith('.jsonl')) return raw;
  if (raw.length === 0 || raw.endsWith('\n')) return raw;

  const nowMs = options.nowMs ?? Date.now();
  const quietMs = options.incompleteWriteQuietMs ?? DEFAULT_INCOMPLETE_WRITE_QUIET_MS;
  if (nowMs - file.mtimeMs >= quietMs) return raw;

  const lastNewline = raw.lastIndexOf('\n');
  return lastNewline >= 0 ? raw.slice(0, lastNewline + 1) : '';
}

async function collectTranscriptFiles(path: string, out: AgentTranscriptFile[]): Promise<void> {
  const info = await stat(path);
  if (info.isFile()) {
    if (isTranscriptFilePath(path)) {
      out.push({ path, size: info.size, mtimeMs: info.mtimeMs });
    }
    return;
  }
  if (!info.isDirectory()) return;

  const entries = await readdir(path, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const childPath = `${path}/${entry.name}`;
    if (entry.isDirectory()) {
      await collectTranscriptFiles(childPath, out);
    } else if (entry.isFile() && isTranscriptFilePath(entry.name)) {
      const child = await stat(childPath);
      out.push({ path: childPath, size: child.size, mtimeMs: child.mtimeMs });
    }
  }
}

function isTranscriptFilePath(path: string): boolean {
  const normalized = path.toLowerCase();
  return normalized.endsWith('.jsonl') || normalized.endsWith('.json');
}
