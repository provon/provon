// DeepSeek Harness (dsh) integration.
//
// dsh has ONE supported Provon integration: the in-process `@provon/dsh`
// cordis bundle (see ../../../dsh). It guards `tools/pre-execute` and projects
// committed session events into complete turn traces inside the host process,
// with native ask support, spool/retry and a stable conversation identity.
//
// The CLI used to generate self-contained guard/trace `.mjs` plugins that spawned
// the `provon` binary per event. That path was retired: it could not read dsh's
// session events (so semantic/authorization reviews had no conversation context),
// used a different conversation namespace than the bundle, and duplicated every
// decision when both paths were mounted. This module now only:
//   1. detects an existing dsh home / profiles;
//   2. reports the bundle installation guidance;
//   3. removes the retired generated plugins and their patch rows (migration).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HOOK_MARKER, type HookComponent, type UninstallResult } from './merge.js';

const LEGACY_PLUGIN_FILES: Record<HookComponent, string> = {
  guard: 'provon-guard-plugin.mjs',
  trace: 'provon-trace-plugin.mjs',
};

/** Stable patch-row ids, so removal can find the rows older installs wrote. */
const PATCH_ROW_IDS: Record<HookComponent, string> = {
  guard: 'provon-guard-hooks',
  trace: 'provon-trace-hooks',
};

/** dsh home dir — $DSH_HOME when set, else ~/.dsh. */
export function dshHome(): string {
  return process.env.DSH_HOME?.trim() || path.join(os.homedir(), '.dsh');
}

/** Path of a retired generated plugin for one component. */
export function dshPluginPath(component: HookComponent): string {
  return path.join(dshHome(), LEGACY_PLUGIN_FILES[component]);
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

function profilesDir(): string {
  return path.join(dshHome(), 'profiles');
}

/** Profile names under $DSH_HOME/profiles (node_modules is the shared package fallback, not a profile). */
export function listDshProfiles(): string[] {
  try {
    return fs
      .readdirSync(profilesDir(), { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name !== 'node_modules')
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

function profilePatchPath(profile: string): string {
  return path.join(profilesDir(), profile, 'cordis.patch.yml');
}

function patchBlock(component: HookComponent): { begin: string; end: string } {
  const label = `provon-${component}`;
  return {
    begin: `# >>> ${label} hooks >>> (managed by \`provon\`; do not edit this block)`,
    end: `# <<< ${label} hooks <<<`,
  };
}

/** Whether any retired CLI-generated dsh plugin or patch row is still on disk. */
export function legacyDshHooksPresent(): boolean {
  for (const component of ['guard', 'trace'] as const) {
    try {
      if (fs.existsSync(dshPluginPath(component))) return true;
    } catch {
      /* ignore */
    }
  }
  for (const profile of listDshProfiles()) {
    try {
      const content = fs.readFileSync(profilePatchPath(profile), 'utf8');
      if (
        content.includes(HOOK_MARKER) ||
        content.includes(PATCH_ROW_IDS.guard) ||
        content.includes(PATCH_ROW_IDS.trace)
      ) {
        return true;
      }
    } catch {
      /* ignore */
    }
  }
  return false;
}

export interface DshBundleGuidance {
  target: 'dsh';
  integration: '@provon/dsh';
  /** Why the CLI no longer installs generated hooks for dsh. */
  reason: string;
  installCommand: string;
  keyHint: string;
  restart: string;
  profiles: string[];
  legacyInstalled: boolean;
  cleanupCommand: string;
}

/** User-facing migration/onboarding guidance for the supported dsh bundle. */
export function dshBundleGuidance(): DshBundleGuidance {
  const profiles = listDshProfiles();
  const profileFlag = profiles[0] ? ` --profile ${profiles[0]}` : '';
  return {
    target: 'dsh',
    integration: '@provon/dsh',
    reason:
      'The in-process @provon/dsh plugin guards tool calls with full conversation context and records complete turn traces; the retired CLI-generated hooks were guard-only and could not feed session diagnosis.',
    installCommand: `dsh plugin${profileFlag} add @provon/dsh`,
    keyHint:
      'Set the project API key in Settings → Plugins → Provon (apiKey), or export PROVON_API_KEY before starting dsh. The key needs evaluations:invoke and telemetry:ingest.',
    restart: 'Restart dsh after installing the plugin, then verify with /provon.',
    profiles,
    legacyInstalled: legacyDshHooksPresent(),
    cleanupCommand: 'provon setup guard --agent deepseek-harness --uninstall',
  };
}

/** Remove one component's retired marker-fenced patch block from all profiles. */
function unpatchProfileYml(profile: string, component: HookComponent): boolean {
  const patchPath = profilePatchPath(profile);
  let content = '';
  try {
    content = fs.readFileSync(patchPath, 'utf8');
  } catch {
    return false;
  }

  const { begin, end } = patchBlock(component);
  const beginRe = new RegExp(begin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const endRe = new RegExp(end.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

  if (!beginRe.test(content) || !endRe.test(content)) return false;

  const beginIdx = content.search(beginRe);
  const endMatch = content.slice(beginIdx).match(endRe);
  if (!endMatch || endMatch.index === undefined) return false;
  const endIdx = beginIdx + endMatch.index + endMatch[0].length;
  content = content.slice(0, beginIdx) + content.slice(endIdx);
  content = content.replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
  fs.writeFileSync(patchPath, content, 'utf8');
  return true;
}

/**
 * Remove ALL retired CLI-generated dsh components (guard + trace plugin files
 * and their cordis.patch.yml rows). The legacy path is fully retired, so a
 * single cleanup clears both even when invoked from one component's uninstall.
 */
export function uninstallDshHooks(): UninstallResult {
  let existed = false;
  let removed = 0;

  for (const component of ['guard', 'trace'] as const) {
    const pluginPath = dshPluginPath(component);
    try {
      if (fs.existsSync(pluginPath)) {
        const content = fs.readFileSync(pluginPath, 'utf8');
        if (content.includes(HOOK_MARKER) || content.includes('Provon DeepSeek Harness')) {
          fs.unlinkSync(pluginPath);
          removed++;
        }
        existed = true;
      }
    } catch {
      /* best-effort */
    }

    for (const profile of listDshProfiles()) {
      try {
        if (unpatchProfileYml(profile, component)) {
          existed = true;
          removed++;
        }
      } catch {
        /* best-effort */
      }
    }
  }

  return { target: 'dsh', path: dshHome(), scope: 'global', existed, removed };
}
