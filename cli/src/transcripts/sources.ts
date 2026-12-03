import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { expandHomePath } from '../parsing.js';

export interface AgentTranscriptSourcePath {
  path: string;
  available: boolean;
}

export function defaultAgentTranscriptPaths(homePath = homedir()): string[] {
  return [
    resolve(homePath, '.claude/projects'),
    resolve(homePath, '.codex/sessions'),
    resolve(homePath, '.pi/agent/sessions'),
  ];
}

function resolveTranscriptSourcePath(path: string, homePath = homedir()): string {
  return resolve(expandHomePath(path, { HOME: homePath }));
}

export async function resolveAgentTranscriptSourcePaths(
  paths: readonly string[],
  homePath = homedir(),
): Promise<AgentTranscriptSourcePath[]> {
  const candidates = paths.length > 0 ? paths : defaultAgentTranscriptPaths(homePath);
  const normalized = [
    ...new Set(candidates.map((path) => resolveTranscriptSourcePath(path, homePath))),
  ];
  return Promise.all(
    normalized.map(async (path) => ({
      path,
      available: await pathExists(path),
    })),
  );
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
