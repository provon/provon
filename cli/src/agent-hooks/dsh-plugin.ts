// First-class management for the DeepSeek Harness plugin (`@provon/dsh`).
//
// Unlike the CLI Agent Hook (short-lived host hook processes), dsh loads Provon
// as an in-process cordis bundle. This module drives the official `dsh plugin`
// CLI, verifies the bundle layer, and writes the non-secret/secret plugin
// config into the profile's `cordis.patch.yml` using dsh's documented
// `- id: provon` config-override shape.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { CliCommandInputError } from '../cli-errors.js';
import { createAgentDiscovery, type AgentPresence } from './agent-discovery.js';
import { dshHome, listDshProfiles } from './dsh.js';

export const DSH_PLUGIN_PACKAGE = '@provon/dsh';

/** dsh reads the project key from this env var when `apiKey` is absent and `apiKeyEnv` is unset. */
const DEFAULT_API_KEY_ENV = 'PROVON_API_KEY';

/**
 * Package spec passed to `dsh plugin add`. The CLI ships with a matching plugin
 * build: a desktop-bundled copy or a checkout directory is installed by path so
 * local changes apply, while a published CLI pins the registry version it was
 * released with instead of resolving whatever `latest` happens to be.
 */
export function resolveDshPluginPackageSpec(): string {
  const cliRoot = findCliPackageRoot();
  if (cliRoot) {
    const bundled = path.join(cliRoot, 'dsh-plugin');
    if (fs.existsSync(path.join(bundled, 'package.json'))) return bundled;
  }
  try {
    const manifestPath = fileURLToPath(import.meta.resolve('@provon/dsh/package.json'));
    const packageRoot = fs.realpathSync(path.dirname(manifestPath));
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { version?: unknown };
    if (!packageRoot.split(path.sep).includes('node_modules')) return packageRoot;
    return typeof manifest.version === 'string' && manifest.version
      ? `${DSH_PLUGIN_PACKAGE}@${manifest.version}`
      : DSH_PLUGIN_PACKAGE;
  } catch {
    return DSH_PLUGIN_PACKAGE;
  }
}

function findCliPackageRoot(): string | null {
  let directory = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth += 1) {
    try {
      const manifest = JSON.parse(
        fs.readFileSync(path.join(directory, 'package.json'), 'utf8'),
      ) as { name?: unknown };
      if (manifest.name === '@provon/cli') return directory;
    } catch {
      /* keep walking up */
    }
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return null;
}

export interface DshRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

export type DshRunner = (args: string[], options?: { timeoutMs?: number }) => DshRunResult;

function runDsh(
  executable: string,
  args: string[],
  options: { timeoutMs?: number } = {},
): DshRunResult {
  try {
    const result = spawnSync(executable, args, {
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

/** Resolve once and run only for explicit plugin mutations, never discovery. */
function discoveredDshRunner(): DshRunner | null {
  const cli = createAgentDiscovery().resolve('dsh').cli;
  return cli ? (args, options) => runDsh(cli, args, options) : null;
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

function lastOutputLine(output: string): string | null {
  const line = output
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .at(-1);
  return line ? line.slice(0, 240) : null;
}

export interface DshPluginConfigOverrides {
  apiKey?: string;
  apiOrigin?: string;
  organizationId?: string;
  mode?: 'protect' | 'observe';
  guardFailMode?: 'open' | 'closed';
  memoryMode?: 'off' | 'inject';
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
  delete config.projectId;
  if (overrides.organizationId) config.orgId = overrides.organizationId;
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

/**
 * Removes the Provon config override (including the stored project key) from a
 * profile patch. Uninstalling the bundle must not leave a stale key or project
 * binding behind.
 */
export function clearDshPluginConfig(profile: string): DshConfigWrite {
  const file = patchPathFor(profile)!;
  let entries: unknown[] = [];
  let raw = '';
  try {
    raw = fs.readFileSync(file, 'utf8');
    const parsed: unknown = parseYaml(raw);
    if (Array.isArray(parsed)) entries = parsed;
  } catch {
    return { path: file, backup: null, changed: false };
  }
  const next = entries.filter(
    (item) => !(item && typeof item === 'object' && (item as { id?: unknown }).id === 'provon'),
  );
  if (next.length === entries.length) return { path: file, backup: null, changed: false };
  const backup = `${file}.bak.${Date.now()}`;
  fs.writeFileSync(backup, raw, { mode: 0o600 });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, stringifyYaml(next), { mode: 0o600 });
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
  } catch {
    /* unreadable → not present */
  }
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
      dsh?: { profile?: { bundles?: unknown } };
    };
    const bundles = manifest.dsh?.profile?.bundles;
    if (Array.isArray(bundles) && bundles.includes(DSH_PLUGIN_PACKAGE)) return true;
  } catch {
    /* missing or unreadable manifest */
  }
  try {
    const patch = path.join(dir, 'cordis.patch.yml');
    if (fs.existsSync(patch) && fs.readFileSync(patch, 'utf8').includes(DSH_PLUGIN_PACKAGE)) {
      return true;
    }
  } catch {
    /* missing or unreadable patch */
  }
  return false;
}

/** Version of the plugin package installed in a profile, if readable. */
export function dshBundleVersion(profile: string | null): string | null {
  if (!profile) return null;
  try {
    const manifest = JSON.parse(
      fs.readFileSync(
        path.join(profileDir(profile), 'node_modules', DSH_PLUGIN_PACKAGE, 'package.json'),
        'utf8',
      ),
    ) as { version?: unknown };
    return typeof manifest.version === 'string' ? manifest.version : null;
  } catch {
    return null;
  }
}

/** Version a package spec installs, for path specs and pinned registry specs. */
export function dshPluginSpecVersion(spec = resolveDshPluginPackageSpec()): string | null {
  const prefix = `${DSH_PLUGIN_PACKAGE}@`;
  if (spec.startsWith(prefix)) return spec.slice(prefix.length) || null;
  if (spec === DSH_PLUGIN_PACKAGE) return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(spec, 'package.json'), 'utf8')) as {
      version?: unknown;
    };
    return typeof manifest.version === 'string' ? manifest.version : null;
  } catch {
    return null;
  }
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
  /** Override the package spec passed to `dsh plugin add` (tests or explicit installs). */
  packageSpec?: string;
}

export function installDshPlugin(options: InstallDshPluginOptions): DshPluginInstallResult {
  const run = options.runner ?? discoveredDshRunner();
  if (!run) {
    throw new CliCommandInputError(
      'plugin.dsh.cli_missing',
      'The `dsh` CLI could not be located. Install DeepSeek Harness first, then run `provon plugin install dsh`.',
    );
  }

  const resolved = resolveDshProfile(options.profile);
  if (!options.profile && resolved.profiles.length > 1) {
    throw new CliCommandInputError(
      'plugin.dsh.profile_required',
      `Multiple dsh profiles exist (${resolved.profiles.join(', ')}). Re-run with --dsh-profile <name>.`,
      { details: { profiles: resolved.profiles } },
    );
  }
  if (!options.profile && resolved.profiles.length === 0) {
    throw new CliCommandInputError(
      'plugin.dsh.profile_missing',
      'No DeepSeek Harness profile was found. Open DeepSeek Harness once to create a profile, then retry.',
    );
  }

  const packageSpec = options.packageSpec ?? resolveDshPluginPackageSpec();
  const args = [
    'plugin',
    ...(resolved.profile ? ['--profile', resolved.profile] : []),
    'add',
    packageSpec,
  ];
  const add = run(args);
  if (add.status !== 0) {
    const detail = add.error ?? lastOutputLine(outputTail(add));
    throw new CliCommandInputError(
      'plugin.dsh.install_failed',
      `\`dsh plugin add ${packageSpec}\` failed${detail ? `: ${detail}` : ''}.`,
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
  let keyConfigured = Boolean(options.apiKey || process.env[DEFAULT_API_KEY_ENV]);

  if (profile) {
    const write = writeDshPluginConfig(profile, {
      apiKey: options.apiKey,
      apiOrigin: options.apiOrigin,
      organizationId: options.organizationId,
      mode: options.mode,
      guardFailMode: options.guardFailMode,
      memoryMode: options.memoryMode,
    });
    configPath = write.path;
    backup = write.backup;
    keyConfigured = profileKeyConfigured(readProvonConfig(profile));
  } else {
    warnings.push(
      'No dsh profile could be resolved after install. Open Settings → Plugins → Provon to set the project API key, or export PROVON_API_KEY before starting dsh.',
    );
  }

  if (!keyConfigured) {
    warnings.push(
      'No project API key was provided. Set it in dsh Settings → Plugins → Provon (apiKey), or export PROVON_API_KEY before starting dsh. The key needs guard:invoke, telemetry:ingest, and memory:read.',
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
}

export function uninstallDshPlugin(
  options: { profile?: string; runner?: DshRunner } = {},
): DshPluginUninstallResult {
  const run = options.runner ?? discoveredDshRunner();
  const resolved = resolveDshProfile(options.profile);
  if (!options.profile && resolved.profiles.length > 1) {
    throw new CliCommandInputError(
      'plugin.dsh.profile_required',
      `Multiple dsh profiles exist (${resolved.profiles.join(', ')}). Re-run with --dsh-profile <name>.`,
      { details: { profiles: resolved.profiles } },
    );
  }

  let removedFromDsh = false;
  let outputTailText = '';
  if (run) {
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
  if (removedFromDsh && resolved.profile) {
    clearDshPluginConfig(resolved.profile);
    removeResidualDshPluginPackage(resolved.profile);
  }

  return {
    profile: resolved.profile,
    removedFromDsh,
    outputTail: outputTailText,
  };
}

/**
 * `dsh plugin remove` updates the profile manifest and patch but can leave the
 * package directory behind (for example a linked checkout). The bundle check
 * reads that directory, so a successful remove must drop it too.
 */
function removeResidualDshPluginPackage(profile: string): void {
  const packageDir = path.join(
    profileDir(profile),
    'node_modules',
    ...DSH_PLUGIN_PACKAGE.split('/'),
  );
  fs.rmSync(packageDir, { recursive: true, force: true });
}

export interface DshProfileStatus {
  profile: string;
  bundleInstalled: boolean;
  keyConfigured: boolean;
  apiOrigin: string | null;
  orgId: string | null;
  mode: string | null;
  guardFailMode: string | null;
  configPath: string | null;
  manifestPath: string | null;
  lockfilePath: string | null;
}

export interface DshPluginStatus {
  presence: AgentPresence;
  connectable: boolean;
  cliAvailable: boolean;
  profiles: string[];
  selectedProfile: string | null;
  bundleInstalled: boolean;
  keyConfigured: boolean;
  apiOrigin: string | null;
  orgId: string | null;
  mode: string | null;
  guardFailMode: string | null;
  profileStatuses: DshProfileStatus[];
}

function readProvonConfig(profile: string | null): Record<string, unknown> {
  const patchFile = patchPathFor(profile);
  if (!patchFile) return {};
  try {
    const parsed: unknown = parseYaml(fs.readFileSync(patchFile, 'utf8'));
    if (!Array.isArray(parsed)) return {};
    const entry = parsed.find(
      (item): item is { id?: unknown; config?: Record<string, unknown> } =>
        Boolean(item) && typeof item === 'object' && (item as { id?: unknown }).id === 'provon',
    );
    return entry?.config ?? {};
  } catch {
    return {};
  }
}

function stringField(config: Record<string, unknown>, key: string): string | null {
  const value = config[key];
  return typeof value === 'string' && value ? value : null;
}

/**
 * Mirrors dsh's `resolveConfig`: a profile resolves its key from `apiKey`, or
 * from the env var named by `apiKeyEnv` (default `PROVON_API_KEY`).
 */
function profileKeyConfigured(config: Record<string, unknown>): boolean {
  if (stringField(config, 'apiKey')) return true;
  const apiKeyEnv = stringField(config, 'apiKeyEnv') ?? DEFAULT_API_KEY_ENV;
  return Boolean(process.env[apiKeyEnv]);
}

function dshProfileStatus(profile: string): DshProfileStatus {
  const config = readProvonConfig(profile);
  const dir = profileDir(profile);
  return {
    profile,
    bundleInstalled: dshBundlePresent(profile),
    keyConfigured: profileKeyConfigured(config),
    apiOrigin: stringField(config, 'apiOrigin'),
    orgId: stringField(config, 'orgId'),
    mode: stringField(config, 'mode'),
    guardFailMode: stringField(config, 'guardFailMode'),
    configPath: path.join(dir, 'cordis.patch.yml'),
    manifestPath: path.join(dir, 'package.json'),
    lockfilePath: path.join(dir, 'pnpm-lock.yaml'),
  };
}

export function dshPluginStatus(options: { profile?: string } = {}): DshPluginStatus {
  const resolved = resolveDshProfile(options.profile);
  const profile = options.profile?.trim() || resolved.profile;
  const config = readProvonConfig(profile);
  const discovery = createAgentDiscovery().resolve('dsh');
  return {
    presence: discovery.presence,
    connectable: discovery.connectable && resolved.profiles.length > 0,
    cliAvailable: discovery.cli !== null,
    profiles: resolved.profiles,
    selectedProfile: profile,
    bundleInstalled: dshBundlePresent(profile),
    keyConfigured: profileKeyConfigured(config),
    apiOrigin: stringField(config, 'apiOrigin'),
    orgId: stringField(config, 'orgId'),
    mode: stringField(config, 'mode'),
    guardFailMode: stringField(config, 'guardFailMode'),
    profileStatuses: resolved.profiles.map(dshProfileStatus),
  };
}
