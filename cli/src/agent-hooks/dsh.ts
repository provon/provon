// DeepSeek Harness (dsh) integration.
//
// dsh has ONE supported Provon integration: the in-process `@provon/dsh`
// cordis bundle (see ../../../dsh). It guards `tools/pre-execute` and projects
// committed session events into complete turn traces inside the host process,
// with native ask support, spool/retry and a stable conversation identity.
// This module only detects an existing dsh home / profiles for install gates
// and the plugin installer; installation and removal drive the official
// `dsh plugin` CLI through dsh-plugin.ts.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** dsh home dir — $DSH_HOME when set, else ~/.dsh. */
export function dshHome(): string {
  return process.env.DSH_HOME?.trim() || path.join(os.homedir(), '.dsh');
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
