// First-class management for the DeepSeek Harness plugin (`@provon/dsh`).
//
// Unlike the CLI Agent Hook (short-lived host hook processes), dsh loads Provon
// as an in-process cordis bundle. This module drives the official `dsh plugin`
// CLI, verifies the bundle layer, and writes the non-secret/secret plugin
// config into the profile's `cordis.patch.yml` using dsh's documented
// `- id: provon` config-override shape. It also cleans the retired CLI-generated
// dsh plugins via {@link uninstallDshHooks}.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { CliCommandInputError } from '../cli-errors.js';
import { dshHome, listDshProfiles, legacyDshHooksPresent, uninstallDshHooks } from './dsh.js';

export const DSH_PLUGIN_PACKAGE = '@provon/dsh';

export interface DshRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

export type DshRunner = (args: string[], options?: { timeoutMs?: number }) => DshRunResult;

function defaultRunner(args: string[], options: { timeoutMs?: number } = {}): DshRunResult {
  try {
    const result = spawnSync('dsh', args, {
      encoding: 'utf8',
      timeout: options.timeoutMs ?? 120_000,
      env: process.env,
    });
    return {
      status: result.status,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      error: result.error?.message,
    };
  } catch (error) {
    return {
      status: null,
      stdout: '',
      stderr: '',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Whether a `dsh` executable is reachable on PATH. */
export function dshCliAvailable(): boolean {
  const result = spawnSync('sh', ['-c', 'command -v dsh || which dsh'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return result.status === 0 && Boolean((result.stdout ?? '').trim());
}

export interface ResolvedDshProfile {
  /** Profile name to pass to `dsh --profile`; null when dsh's default is used. */
  profile: string | null;
  profiles: string[];
}

/**
 * Resolve the target profile. Explicit wins. With no explicit profile, a
 * single existing profile is selected; multiple profiles require an explicit
 * choice; zero profiles means dsh's own default applies.
 */
export function resolveDshProfile(explicit?: string): ResolvedDshProfile {
  const profiles = listDshProfiles();
  const requested = explicit?.trim();
  if (requested) return { profile: requested, profiles };
  if (profiles.length === 1) return { profile: profiles[0]!, profiles };
  return { profile: null, profiles };
}

function profileDir(profile: string): string {
  return path.join(dshHome(), 'profiles', profile);
}

function patchPathFor(profile: string | null): string | null {
  if (!profile) return null;
  return path.join(profileDir(profile), 'cordis.patch.yml');
}

function outputTail(result: DshRunResult, max = 800): string {
  const text = `${result.stdout}\n${result.stderr}`.trim();
  return text.length > max ? text.slice(-max) : text;
}

export interface DshPluginConfigOverrides {
  apiKey?: string;
  apiOrigin?: string;
  mode?: 'protect' | 'observe';
  guardFailMode?: 'open' | 'closed';
  memoryMode?: 'off' | 'mcp' | 'inject' | 'both';
}

export interface DshConfigWrite {
  path: string;
  backup: string | null;
  changed: boolean;
}

/**
 * Merge Provon config overrides into the profile patch's `- id: provon` entry.
 * A timestamped backup is written before rewriting an existing file. The patch
 * is the documented id-targeted override layer applied after bundle layers.
 */
export function writeDshPluginConfig(
  profile: string,
  overrides: DshPluginConfigOverrides,
): DshConfigWrite {
  const file = patchPathFor(profile)!;
  let entries: unknown[] = [];
  let raw = '';
  try {
    raw = fs.readFileSync(file, 'utf8');
    const parsed: unknown = parseYaml(raw);
    if (Array.isArray(parsed)) entries = parsed;
  } catch {
    entries = [];
  }

  let entry = entries.find(
    (item): item is { id: string; config?: Record<string, unknown> } =>
      Boolean(item) && typeof item === 'object' && (item as { id?: unknown }).id === 'provon',
  );
  if (!entry) {
    entry = { id: 'provon' };
    entries.push(entry);
  }
  const config: Record<string, unknown> = { ...(entry.config ?? {}) };
  if (overrides.apiKey) config.apiKey = overrides.apiKey;
  if (overrides.apiOrigin) config.apiOrigin = overrides.apiOrigin;
  if (overrides.mode) config.mode = overrides.mode;
  if (overrides.guardFailMode) config.guardFailMode = overrides.guardFailMode;
  if (overrides.memoryMode) config.memoryMode = overrides.memoryMode;
  entry.config = config;

  let backup: string | null = null;
  if (raw.trim()) {
    backup = `${file}.bak.${Date.now()}`;
    fs.writeFileSync(backup, raw, { mode: 0o600 });
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, stringifyYaml(entries), { mode: 0o600 });
  return { path: file, backup, changed: true };
}

/** Whether the bundle is visibly installed for a profile (filesystem evidence). */
export function dshBundlePresent(profile: string | null): boolean {
  if (!profile) return false;
  const dir = profileDir(profile);
  try {
    if (fs.existsSync(path.join(dir, 'node_modules', DSH_PLUGIN_PACKAGE, 'package.json'))) {
      return true;
    }
    const patch = path.join(dir, 'cordis.patch.yml');
    if (fs.existsSync(patch) && fs.readFileSync(patch, 'utf8').includes(DSH_PLUGIN_PACKAGE)) {
      return true;
    }
  } catch {
    /* unreadable → not present */
  }
  return false;
}

export interface DshPluginInstallResult {
  profile: string | null;
  profiles: string[];
  installed: boolean;
  verified: boolean;
  configPath: string | null;
  keyConfigured: boolean;
  backup: string | null;
  outputTail: string;
  warnings: string[];
}

export interface InstallDshPluginOptions extends DshPluginConfigOverrides {
  profile?: string;
  runner?: DshRunner;
}

export function installDshPlugin(options: InstallDshPluginOptions): DshPluginInstallResult {
  const run = options.runner ?? defaultRunner;
  if (!options.runner && !dshCliAvailable()) {
    throw new CliCommandInputError(
      'plugin.dsh.cli_missing',
      'The `dsh` CLI was not found on PATH. Install DeepSeek Harness first, then run `provon plugin install dsh`.',
    );
  }

  const resolved = resolveDshProfile(options.profile);
  if (!options.profile && resolved.profiles.length > 1) {
    throw new CliCommandInputError(
      'plugin.dsh.profile_required',
      `Multiple dsh profiles exist (${resolved.profiles.join(', ')}). Re-run with --profile <name>.`,
      { details: { profiles: resolved.profiles } },
    );
  }

  const args = [
    'plugin',
    ...(resolved.profile ? ['--profile', resolved.profile] : []),
    'add',
    DSH_PLUGIN_PACKAGE,
  ];
  const add = run(args);
  if (add.status !== 0) {
    throw new CliCommandInputError(
      'plugin.dsh.install_failed',
      `\`dsh plugin add ${DSH_PLUGIN_PACKAGE}\` failed${add.error ? `: ${add.error}` : ''}.`,
      { details: { args, output: outputTail(add) } },
    );
  }

  // The add may create the first profile; re-resolve when we started with none.
  let profile = resolved.profile;
  if (!profile) {
    const after = resolveDshProfile();
    if (after.profiles.length === 1) profile = after.profiles[0]!;
  }

  const warnings: string[] = [];
  let configPath: string | null = null;
  let backup: string | null = null;
  let keyConfigured = Boolean(options.apiKey || process.env.PROVON_API_KEY);

  if (profile) {
    const write = writeDshPluginConfig(profile, {
      apiKey: options.apiKey,
      apiOrigin: options.apiOrigin,
      mode: options.mode,
      guardFailMode: options.guardFailMode,
    });
    configPath = write.path;
    backup = write.backup;
    keyConfigured = Boolean(options.apiKey) || Boolean(process.env.PROVON_API_KEY);
  } else {
    warnings.push(
      'No dsh profile could be resolved after install. Open Settings → Plugins → Provon to set the project API key, or export PROVON_API_KEY before starting dsh.',
    );
  }

  if (!keyConfigured) {
    warnings.push(
      'No project API key was provided. Set it in dsh Settings → Plugins → Provon (apiKey), or export PROVON_API_KEY before starting dsh. The key needs guard:invoke and telemetry:ingest.',
    );
  }
  warnings.push(
    'Restart dsh (or reload the profile) for the plugin to load. Configure rules in the Provon Workbench → Rules.',
  );

  return {
    profile,
    profiles: listDshProfiles(),
    installed: true,
    verified: dshBundlePresent(profile),
    configPath,
    keyConfigured,
    backup,
    outputTail: outputTail(add),
    warnings,
  };
}

export interface DshPluginUninstallResult {
  profile: string | null;
  removedFromDsh: boolean;
  outputTail: string;
  legacyCleanup: { removed: number; existed: boolean };
}

export function uninstallDshPlugin(
  options: { profile?: string; runner?: DshRunner } = {},
): DshPluginUninstallResult {
  const run = options.runner ?? defaultRunner;
  const resolved = resolveDshProfile(options.profile);
  if (!options.profile && resolved.profiles.length > 1) {
    throw new CliCommandInputError(
      'plugin.dsh.profile_required',
      `Multiple dsh profiles exist (${resolved.profiles.join(', ')}). Re-run with --profile <name>.`,
      { details: { profiles: resolved.profiles } },
    );
  }

  let removedFromDsh = false;
  let outputTailText = '';
  // Only invoke the dsh CLI when it is available; the retired-artifact cleanup
  // below still runs for filesystem-only installs/tests.
  if (options.runner || dshCliAvailable()) {
    const args = [
      'plugin',
      ...(resolved.profile ? ['--profile', resolved.profile] : []),
      'remove',
      DSH_PLUGIN_PACKAGE,
    ];
    const result = run(args);
    removedFromDsh = result.status === 0;
    outputTailText = outputTail(result);
  }

  const legacyCleanup = uninstallDshHooks();
  return {
    profile: resolved.profile,
    removedFromDsh,
    outputTail: outputTailText,
    legacyCleanup: { removed: legacyCleanup.removed, existed: legacyCleanup.existed },
  };
}

export interface DshPluginStatus {
  cliAvailable: boolean;
  profiles: string[];
  selectedProfile: string | null;
  bundleInstalled: boolean;
  keyConfigured: boolean;
  apiOrigin: string | null;
  mode: string | null;
  guardFailMode: string | null;
  legacyHooksPresent: boolean;
}

export function dshPluginStatus(options: { profile?: string } = {}): DshPluginStatus {
  const resolved = resolveDshProfile(options.profile);
  const profile = options.profile?.trim() || resolved.profile;
  const patchFile = patchPathFor(profile);
  let config: Record<string, unknown> = {};
  if (patchFile) {
    try {
      const parsed: unknown = parseYaml(fs.readFileSync(patchFile, 'utf8'));
      if (Array.isArray(parsed)) {
        const entry = parsed.find(
          (item): item is { id?: unknown; config?: Record<string, unknown> } =>
            Boolean(item) && typeof item === 'object' && (item as { id?: unknown }).id === 'provon',
        );
        config = entry?.config ?? {};
      }
    } catch {
      /* unreadable patch → report defaults */
    }
  }
  return {
    cliAvailable: dshCliAvailable(),
    profiles: resolved.profiles,
    selectedProfile: profile,
    bundleInstalled: dshBundlePresent(profile),
    keyConfigured: Boolean(config.apiKey) || Boolean(process.env.PROVON_API_KEY),
    apiOrigin: typeof config.apiOrigin === 'string' ? config.apiOrigin : null,
    mode: typeof config.mode === 'string' ? config.mode : null,
    guardFailMode: typeof config.guardFailMode === 'string' ? config.guardFailMode : null,
    legacyHooksPresent: legacyDshHooksPresent(),
  };
}
