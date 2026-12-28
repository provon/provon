// DeepSeek Harness (dsh) integration.
//
// dsh has ONE supported Provon integration: the in-process `@provon/dsh`
// cordis bundle (see ../../../dsh). It guards `tools/pre-execute` and projects
// committed session events into complete turn traces inside the host process,
// with native ask support, spool/retry and a stable conversation identity.
// This module owns dsh home detection and the credential refs one-shot runs
// inherit from the user's dsh setup; installation and removal drive the
// official `dsh plugin` CLI through dsh-plugin.ts.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';

/** dsh home dir — $DSH_HOME when set, else ~/.dsh. */
export function dshHome(env?: NodeJS.ProcessEnv): string {
  if (env) {
    return env.DSH_HOME?.trim() || path.join(env.HOME?.trim() || os.homedir(), '.dsh');
  }
  return process.env.DSH_HOME?.trim() || path.join(os.homedir(), '.dsh');
}

/**
 * Environment refs stored by dsh's credentials service. dsh headless runs use
 * launch-time credentials instead of the interactive credentials store, so
 * the runner hands these refs to the child process; an explicitly exported
 * environment variable still takes precedence.
 */
export function dshCredentialRefs(env?: NodeJS.ProcessEnv): Record<string, string> {
  const file = path.join(dshHome(env), '.credentials.yaml');
  try {
    const stat = fs.statSync(file);
    if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) return {};
    const document = parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (!document || typeof document !== 'object' || Array.isArray(document)) return {};
    const { version, refs } = document as { version?: unknown; refs?: unknown };
    if (version !== 1 || !refs || typeof refs !== 'object' || Array.isArray(refs)) return {};
    const values: Record<string, string> = {};
    for (const [key, value] of Object.entries(refs as Record<string, unknown>)) {
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && typeof value === 'string' && value) {
        values[key] = value;
      }
    }
    return values;
  } catch {
    return {};
  }
}

/**
 * Whether dsh's global home exists (~/.dsh / $DSH_HOME) — sessions, profiles
 * and settings all live under it, so its presence is the install evidence.
 * ORed with `which dsh` by the install-hooks gate.
 */
export function dshConfigPresent(): boolean {
  try {
    return fs.existsSync(dshHome());
  } catch {
    return false;
  }
}

/** Profile names under $DSH_HOME/profiles (node_modules is the shared package fallback, not a profile). */
export function listDshProfiles(): string[] {
  try {
    return fs
      .readdirSync(path.join(dshHome(), 'profiles'), { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name !== 'node_modules')
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}
