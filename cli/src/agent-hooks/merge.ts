// Hook-config merge helpers used by every agent-hook installer (Claude + Codex +
// Cursor, plus the generated plugins). Idempotent by OWNERSHIP: a hook is ours
// when its command invokes the unified Provon hook entry —
// `provon hook invoke <source> <event>`. A re-install replaces our entries for
// the same event and appends fresh ones, leaving other tools' hooks untouched.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { agentCatalogEntry, type AgentCatalogTarget } from '@provon/agent-catalog';
import { hookPhaseForEvent, type HookPhase } from './hook-event-phase.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Text marker embedded in generated plugin files so uninstall can identify
 * Provon-owned files without relying only on the current config environment.
 */
export const HOOK_MARKER = 'PROVON_TRACE_HOOK';

/**
 * The aggregated hook-config env var: one JSON object per reporting target, or
 * an array of them (multi-target — what `--append` now produces instead of a
 * second hook entry).
 *
 * NOT an ownership marker: `PROVON_TRACE_CONFIG` is the single env var that
 * carries every reporting target. Deciding ownership by its presence would make
 * a plain install delete hooks that bake the same var for other reasons; hence
 * {@link isProvonOwnedCommand} matches on the invoked entry instead.
 */
export const CONFIG_ENV = 'PROVON_TRACE_CONFIG';

/**
 * The unified runtime entry every hook invokes —
 * `provon hook invoke <source> <event>` (see {@link buildHookInvokeCommand}).
 * Flags between the bin and the subcommand are tolerated; the bound keeps the
 * scan linear.
 */
const HOOK_INVOKE_PATTERNS: RegExp[] = [
  /\bprovon(?:\.cmd|\.exe)?\b[^\n]{0,200}?\bhook\s+invoke\b/,
  // Self-contained launcher form: "<node>" "<abs>/.../bin.js" hook invoke …
  /[\\/]bin\.js['"]?[^\n]{0,160}?\bhook\s+invoke\b/,
];

function matchesAny(command: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((re) => re.test(command));
}

/** Extract the host and event from a recognized Provon launcher command. */
function hookInvocation(command: string): { source: string; event: string } | null {
  if (!matchesAny(command, HOOK_INVOKE_PATTERNS)) return null;
  const match = /\bhook\s+invoke\b([\s\S]{0,200}?)$/.exec(command);
  if (!match) return null;
  const [source, event] = (match[1] ?? '')
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/^['"]|['"]$/g, ''))
    .filter(Boolean);
  return source && event ? { source, event } : null;
}

/**
 * Phase of a stored Provon command. Returns null for commands that are not
 * current Provon hook entries.
 */
export function provonCommandPhase(command: string): HookPhase | null {
  const invocation = hookInvocation(command);
  return invocation ? hookPhaseForEvent(invocation.event) : null;
}

export function isProvonCommandForTarget(command: string, target: AgentCatalogTarget): boolean {
  const invocation = hookInvocation(command);
  return (
    invocation != null && agentCatalogEntry(invocation.source.toLowerCase())?.target === target
  );
}

/** Whether a command is a trace/evidence hook. */
export function isProvonTraceCommand(cmd: string): boolean {
  return provonCommandPhase(cmd) === 'evidence';
}

/** Whether a command is a guard/decision hook. */
export function isProvonGuardCommand(cmd: string): boolean {
  return provonCommandPhase(cmd) === 'decision';
}

/** Whether a hook command is ours. */
export function isProvonOwnedCommand(cmd: string): boolean {
  return provonCommandPhase(cmd) !== null;
}

/** Which event set an installer owns; guard and trace stay distinct merge sets. */
export type HookComponent = 'guard' | 'trace';

const OWNED_BY_COMPONENT: Record<HookComponent, (cmd: string) => boolean> = {
  guard: isProvonGuardCommand,
  trace: isProvonTraceCommand,
};

/** The ownership predicate for one component. */
export function isComponentCommand(
  component: HookComponent,
  target?: AgentCatalogTarget,
): (cmd: string) => boolean {
  const matches = OWNED_BY_COMPONENT[component];
  return target ? (cmd) => matches(cmd) && isProvonCommandForTarget(cmd, target) : matches;
}

export interface HookCommand {
  type: 'command';
  command: string;
  timeout?: number;
  async?: boolean;
}

export interface HookEntry {
  matcher?: string;
  hooks: HookCommand[];
}

/**
 * The executable text of one hook command. First-party CLI hosts store it in
 * `command`; GitHub Copilot CLI splits the same shell command into `bash` /
 * `powershell` fields. Everything that inspects or prunes hooks goes through
 * this accessor so both entry shapes behave identically.
 */
export function hookCommandText(
  hook: HookCommand | HookEntry | Record<string, unknown> | undefined,
): string | undefined {
  if (!hook || typeof hook !== 'object') return undefined;
  const record = hook as Record<string, unknown>;
  for (const key of ['command', 'bash', 'powershell']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return undefined;
}

/**
 * Where a host keeps its `<Event> → HookEntry[]` map inside its config JSON.
 * Claude/Codex put it at the top-level `hooks`; Cursor uses the same flat layout.
 * Every file-level helper below takes this so one implementation serves both.
 */
export type HookEventsPath = readonly string[];
export const DEFAULT_EVENTS_PATH: HookEventsPath = ['hooks'];

/** The events map at `path` inside an already-parsed config object ({} when absent). */
export function readHookEvents(
  data: Record<string, any>,
  path: HookEventsPath = DEFAULT_EVENTS_PATH,
): Record<string, HookEntry[]> {
  let node: any = data;
  for (const key of path) {
    if (!node || typeof node !== 'object') return {};
    node = node[key];
  }
  return node && typeof node === 'object' && !Array.isArray(node) ? node : {};
}

/**
 * Write the events map back at `path`, creating intermediate objects as needed.
 * `events === null` deletes it and prunes any container it left empty — so an
 * uninstall drops `hooks` entirely rather than leaving `{"hooks":{}}`.
 */
function writeHookEvents(
  data: Record<string, any>,
  path: HookEventsPath,
  events: Record<string, HookEntry[]> | null,
): void {
  const chain: Record<string, any>[] = [data];
  for (const key of path.slice(0, -1)) {
    const parent = chain[chain.length - 1]!;
    if (!parent[key] || typeof parent[key] !== 'object' || Array.isArray(parent[key])) {
      if (events === null) return; // nothing to delete
      parent[key] = {};
    }
    chain.push(parent[key] as Record<string, any>);
  }
  const leafKey = path[path.length - 1]!;
  const leafParent = chain[chain.length - 1]!;
  if (events === null) {
    delete leafParent[leafKey];
    // Prune containers we emptied (walk back up; never touch a node with siblings).
    for (let i = chain.length - 1; i > 0; i--) {
      const node = chain[i]!;
      if (Object.keys(node).length) break;
      const prev = chain[i - 1]!;
      const prevKey = path[i - 1]!;
      delete prev[prevKey];
    }
    return;
  }
  leafParent[leafKey] = events;
}

/** Result of an uninstall pass over one hooks file. */
export interface UninstallResult {
  target: string;
  path: string;
  scope: 'global' | 'project';
  /** False when the settings/hooks file didn't exist. */
  existed: boolean;
  /** How many Provon-owned hook commands were removed. */
  removed: number;
}

/**
 * Merge our new hook entries into the existing map: replace our previous primary
 * (config-style, or legacy env-style without APPEND_MARKER), then append the
 * fresh one. Legacy `--append`-installed hook entries are preserved, so
 * re-running install never wipes them; other tools' hooks and the other hook
 * component are untouched. (`--append` no longer adds hook entries — it grows the
 * primary hook's PROVON_TRACE_CONFIG array instead; see {@link buildConfigElements}.)
 */
export function mergeHookEvents(
  existing: Record<string, HookEntry[]>,
  additions: Record<string, HookEntry[]>,
  shouldRemove: (command: string) => boolean,
): Record<string, HookEntry[]> {
  const merged: Record<string, HookEntry[]> = { ...existing };
  for (const [event, newEntries] of Object.entries(additions)) {
    const current = Array.isArray(merged[event]) ? merged[event] : [];
    const kept = pruneHooks(current, shouldRemove).entries;
    merged[event] = [...kept, ...newEntries];
  }
  return merged;
}

export function componentReplacePredicate(component: HookComponent): (cmd: string) => boolean {
  return component === 'trace' ? isProvonTraceCommand : isProvonGuardCommand;
}

/**
 * The hook commands of one event entry. Claude/Codex group them as
 * `{matcher?, hooks:[…]}`; Cursor's flat events list the handler objects
 * `{type, command, timeout}` directly — such an entry IS its single hook.
 * Everything that walks entries goes through here so both layouts are read,
 * pruned and rewritten alike.
 */
export function entryHooks(entry: HookEntry | HookCommand | undefined): HookCommand[] {
  if (!entry || typeof entry !== 'object') return [];
  if (Array.isArray((entry as HookEntry).hooks)) return (entry as HookEntry).hooks;
  return hookCommandText(entry) ? [entry as HookCommand] : [];
}

/** Remove hook commands matching `shouldRemove` from one event's entries. */
function pruneHooks(
  entries: HookEntry[],
  shouldRemove: (command: string) => boolean,
): { entries: HookEntry[]; removed: number } {
  let removed = 0;
  const kept = entries
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return entry;
      if (!Array.isArray(entry.hooks)) {
        // Flat handler entry (Cursor/Copilot): drop the entry itself when it's ours.
        const cmd = hookCommandText(entry);
        if (cmd && shouldRemove(cmd)) {
          removed++;
          return null;
        }
        return entry;
      }
      const remaining = entry.hooks.filter((h) => {
        const cmd = hookCommandText(h);
        return !(cmd && shouldRemove(cmd));
      });
      removed += entry.hooks.length - remaining.length;
      return remaining.length ? { ...entry, hooks: remaining } : null;
    })
    .filter((e): e is HookEntry => Boolean(e));
  return { entries: kept, removed };
}

/** Strip our hooks of one component (replace + append) across every event. */
export function removeOwnedHooksFromEvents(
  existing: Record<string, HookEntry[]>,
  shouldRemove: (command: string) => boolean,
): {
  events: Record<string, HookEntry[]>;
  removed: number;
} {
  return stripOwnedHooks(existing, shouldRemove);
}

/** Strip our hooks of one component (replace + append) across every event. */
function stripOwnedHooks(
  existing: Record<string, HookEntry[]>,
  shouldRemove: (command: string) => boolean,
): {
  events: Record<string, HookEntry[]>;
  removed: number;
} {
  let removed = 0;
  const events: Record<string, HookEntry[]> = {};
  for (const [event, entries] of Object.entries(existing)) {
    if (!Array.isArray(entries)) {
      events[event] = entries;
      continue;
    }
    const dropped = pruneHooks(entries, shouldRemove);
    removed += dropped.removed;
    if (dropped.entries.length) events[event] = dropped.entries;
  }
  return { events, removed };
}

/**
 * Remove every Provon hook of one component from a hooks JSON file in place,
 * covering both replace- and `--append`-installed ones. Returns whether the file
 * existed and how many hook commands were removed; skips the rewrite when nothing
 * matched, and drops an emptied `hooks` key entirely.
 */
export function uninstallHooksFromFile(
  file: string,
  shouldRemove: (command: string) => boolean,
  eventsPath: HookEventsPath = DEFAULT_EVENTS_PATH,
): { existed: boolean; removed: number } {
  if (!fs.existsSync(file)) return { existed: false, removed: 0 };
  const data = readJsonObject(file);
  const hooks = readHookEvents(data, eventsPath);
  const { events, removed } = stripOwnedHooks(hooks, shouldRemove);
  if (removed === 0) return { existed: true, removed: 0 };
  writeHookEvents(data, eventsPath, Object.keys(events).length ? events : null);
  writeJsonAndTouch(file, data);
  return { existed: true, removed };
}

export function readJsonObject(file: string): Record<string, any> {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Hook config files embed the project API key, so they are readable only by
 * their owner. Generated shell wrappers keep their execute bit for the owner.
 */
export const OWNER_ONLY_FILE_MODE = 0o600;
export const OWNER_ONLY_EXECUTABLE_MODE = 0o700;

/**
 * Write a secret-bearing file with owner-only permissions. `mode` only applies
 * when the file is created, so an existing file is chmodded explicitly too.
 */
export function writeOwnerOnlyFile(
  file: string,
  data: string,
  mode: number = OWNER_ONLY_FILE_MODE,
): void {
  fs.writeFileSync(file, data, { encoding: 'utf8', mode });
  try {
    fs.chmodSync(file, mode);
  } catch {
    /* chmod is best-effort on filesystems without POSIX permissions */
  }
}

/**
 * Write pretty JSON and bump mtime so the agent reloads its config.
 *
 * An existing but unparseable file must never be silently destroyed: preserve
 * its bytes in a timestamped `.corrupt-<ms>.bak` next to the target before
 * overwriting, and return the backup path (null when nothing was backed up).
 */
export function writeJsonAndTouch(file: string, data: unknown): string | null {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let backupPath: string | null = null;
  try {
    if (fs.existsSync(file)) {
      const existing = fs.readFileSync(file, 'utf8');
      if (existing.trim()) {
        try {
          JSON.parse(existing);
        } catch {
          backupPath = `${file}.corrupt-${Date.now()}.bak`;
          writeOwnerOnlyFile(backupPath, existing);
        }
      }
    }
  } catch {
    // Backup is best-effort; the write below still proceeds.
  }
  writeOwnerOnlyFile(file, JSON.stringify(data, null, 2));
  try {
    const now = Date.now() / 1000;
    fs.utimesSync(file, now, now);
  } catch {
    /* mtime bump is best-effort */
  }
  return backupPath;
}

/** Add `entry` to projectRoot/.gitignore, creating the file when needed. */
export function ensureGitignore(projectRoot: string, entry: string): boolean {
  const gi = path.join(projectRoot, '.gitignore');
  try {
    let content = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : '';
    const escaped = entry.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`^/?${escaped}/?$`, 'm').test(content)) return true;
    if (content && !content.endsWith('\n')) content += '\n';
    fs.writeFileSync(gi, `${content}${entry}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether `file` is already tracked by git in `projectRoot`. A `.gitignore`
 * entry cannot protect a tracked file, so a project-scoped hook config that
 * bakes an API key and is already committed needs an explicit warning. Any
 * failure (not a git repo, git absent, outside the work tree) means "not
 * tracked" for the purposes of the warning.
 */
export function isGitTracked(projectRoot: string, file: string): boolean {
  try {
    const relative = path.relative(projectRoot, file);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return false;
    execFileSync('git', ['ls-files', '--error-unmatch', '--', relative], {
      cwd: projectRoot,
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * `PATH="<nodeDir>:$PATH" KEY=val … provon hook invoke <source> <hook>`.
 * The single hidden runtime entry routes `preToolUse` to the synchronous
 * decision path and every evidence event to the detached trace path. Hooks run
 * with a minimal PATH, so the launcher is an absolute node + bin.js pair (see
 * {@link hookLauncher}).
 */
export function buildHookInvokeCommand(
  env: Record<string, string>,
  source: string,
  hook: string,
): string {
  const envStr = Object.entries(env)
    .map(([k, v]) => `${k}=${shellQuote(v)}`)
    .join(' ');
  const nodeDir = path.dirname(stableNodeExecutable());
  // The launcher is absolute, so the hook does not depend on the host PATH or a
  // global `provon` shim. The node-dir prefix stays for child tag scripts.
  return `PATH="${nodeDir}:$PATH" ${envStr} ${hookLauncher()} hook invoke ${source} ${hook}`;
}

/**
 * Resolve a node path that survives runtime upgrades.
 *
 * Homebrew executes node from a versioned Cellar directory
 * (`/opt/homebrew/Cellar/node@22/22.23.5_3/bin/node`) which `brew upgrade`
 * removes; baking that exact path makes the hook fail after an upgrade. The
 * stable prefix symlink (`/opt/homebrew/bin/node`) is updated in place and is
 * preferred when present. Other layouts (nvm, official installers, Windows)
 * keep `process.execPath`.
 */
export function stableNodeExecutable(execPath: string = process.execPath): string {
  if (process.platform === 'win32') return execPath;
  const segments = execPath.split(path.sep);
  const cellarIndex = segments.lastIndexOf('Cellar');
  if (cellarIndex > 0) {
    const prefix = segments.slice(0, cellarIndex).join(path.sep) || path.sep;
    const stable = path.join(prefix, 'bin', 'node');
    try {
      if (fs.existsSync(stable)) return stable;
    } catch {
      /* fall through to the concrete path */
    }
  }
  return execPath;
}

/** Executable that desktop shims export so hook commands bake the stable shim path. */
export const HOOK_LAUNCHER_ENV = 'PROVON_HOOK_LAUNCHER';

/**
 * Shell tokens that launch this CLI entry without consulting PATH.
 *
 * Hooks run in a non-interactive host shell that may inherit a minimal PATH
 * (GUI/IDE-launched agents). A bare `provon` name is therefore not reliable:
 * the installer's node directory is not necessarily the directory holding the
 * `provon` shim (the official layout keeps node under `~/.provon/node/bin` and
 * the shim under `~/.provon/bin`). Bake the stable node binary and absolute
 * entry script that are running the installer — the same pair the runtime uses
 * to re-spawn its detached reporter. Falls back to the bare bin only when the
 * entry path is unavailable (embedded/test hosts).
 */
export function hookLauncher(): string {
  const [command, ...args] = hookLaunchArgv();
  return command === 'provon' && args.length === 0
    ? command
    : [command, ...args].map(shellQuote).join(' ');
}

/** Shared by shell-based hooks and agents that spawn an executable directly. */
export function hookLaunchArgv(): [string, ...string[]] {
  const configured = process.env[HOOK_LAUNCHER_ENV]?.trim();
  if (configured) return [configured];
  const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
  return entry ? [stableNodeExecutable(), entry] : ['provon'];
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Trimmed, de-blanked copy of a repeatable filter; undefined when empty. */
function filterValues(values?: string[]): string[] | undefined {
  const items = (values ?? []).map((v) => v.trim()).filter(Boolean);
  return items.length ? items : undefined;
}

/** The per-target reporting options every installer collects (see install-hooks). */
export interface HookConfigOptions {
  projectId: string;
  /** Provon API base URL — baked ONLY when the caller states one (non-default).
   *  Left unset for a plain install: the runtime then derives it from the stored
   *  profile, so the default host never gets frozen into the hook command. */
  apiUrl?: string;
  /** OTLP ingest base URL — baked ONLY when stated. Unset means the runtime
   *  default (derived from apiUrl). */
  otelUrl?: string;
  /** Project API key for ingest auth. Baked as the element's `api_key` and sent
   *  as the ingest `Authorization` header. Omitted when empty — the hook then
   *  falls back to the stored profile's credential at report time. */
  apiKey?: string;
  /** Repo trigger filter (git origin slugs, e.g. "dp/ab-fe"); report only
   *  sessions in one of these repos (OR). Baked as the element's `repo` array. */
  repo?: string[];
  /** Session start-directory filter; report only sessions whose agent cwd
   *  fuzzy-matches one of these. Baked as the element's `path` array.
   *  Unlike the triggers above this is a hard session gate. */
  path?: string[];
  skill?: string[];
  /** Fuzzy skill-name trigger: case-insensitive substring of the skill name. */
  skillKeyword?: string[];
  mcp?: string[];
  keyword?: string[];
  cli?: string[];
  /** Report mode: "coding"/"coding_write" report only real coding sessions;
   *  "in_repo" only requires the repo; "all"/unset reports every session. */
  mode?: string;
  /** Report level: "summary" strips user/model/tool input+output from every span
   *  (skeleton only); "full"/unset reports content verbatim. */
  reportLevel?: string;
  /** `--disable 1`: bake `disable: "1"` so the hook installs switched off
   *  (registered but reporting nothing until reinstalled without it). */
  disable?: boolean;
  /** Custom tags as inline key-value pairs: baked into the element's custom_tags
   *  and attached to the root span at report time. */
  customTags?: Record<string, string | number | boolean>;
  /** Path to a JSON file of custom tags: read live whenever the hook fires
   *  (editing the file takes effect immediately, no reinstall needed). */
  customTagsFile?: string;
  /** Path to a custom-tag JS script (.js/.cjs); a CommonJS module exporting a
   *  single function invoked when the hook fires. */
  customTagsScript?: string;
  /** `install-hooks --append`: add the target as an extra PROVON_TRACE_CONFIG
   *  element (marked `append: "1"` so plain re-installs preserve it) instead of
   *  replacing the primary target. */
  append?: boolean;
  /** PreToolUse decision when the guard API cannot answer. Defaults to `open`
   *  (allow) so an outage does not stop local work; `closed` denies. */
  guardFailMode?: 'open' | 'closed';
  /** Memory injection chosen at install time. `inject` bakes `memory_mode` so
   *  the SessionStart runtime can emit additionalContext. */
  memoryMode?: 'off' | 'inject';
}

/** One reporting target of the aggregated hook config (a PROVON_TRACE_CONFIG element). */
export type TraceConfigElement = Record<string, unknown>;

/**
 * Build ONE config element from the install options — the per-target unit of
 * PROVON_TRACE_CONFIG. Defaults ("all" mode, "full" level, toggles off) are
 * omitted so the baked JSON stays minimal.
 */
export function traceConfigElement(opts: HookConfigOptions): TraceConfigElement {
  return {
    project_id: opts.projectId,
    // api_url / otel_url are baked only when the install actually stated them.
    // Omitted otherwise: the runtime resolves them from the stored profile, so a
    // default install keeps the hook command short.
    ...(opts.apiUrl?.trim() ? { api_url: opts.apiUrl.trim() } : {}),
    ...(opts.otelUrl?.trim() ? { otel_url: opts.otelUrl.trim() } : {}),
    // Ingest auth: sent verbatim as the `Authorization` header on every ingest
    // POST. Baked only when the install resolved one.
    ...(opts.apiKey?.trim() ? { api_key: opts.apiKey.trim() } : {}),
    // Report triggers (OR): the hook only reports a session once it satisfies ANY
    // value of ANY of these. Each is a JSON array of the repeatable flag's values.
    ...(filterValues(opts.skill) ? { skill: filterValues(opts.skill) } : {}),
    ...(filterValues(opts.skillKeyword) ? { skill_keyword: filterValues(opts.skillKeyword) } : {}),
    ...(filterValues(opts.mcp) ? { mcp: filterValues(opts.mcp) } : {}),
    ...(filterValues(opts.keyword) ? { keyword: filterValues(opts.keyword) } : {}),
    ...(filterValues(opts.cli) ? { cli: filterValues(opts.cli) } : {}),
    // Repo trigger (OR, matched against the session's auto-detected git origin slug).
    ...(filterValues(opts.repo) ? { repo: filterValues(opts.repo) } : {}),
    // Session start-directory gate (hard AND, fuzzy-matched against the agent's cwd).
    ...(filterValues(opts.path) ? { path: filterValues(opts.path) } : {}),
    // --mode coding/coding_write/in_repo gate. "all" is the default behavior.
    ...(opts.mode === 'coding' || opts.mode === 'coding_write' || opts.mode === 'in_repo'
      ? { mode: opts.mode }
      : {}),
    // --report-level summary: skeleton-only reporting. "full" is the default.
    ...(opts.reportLevel === 'summary' ? { report_level: 'summary' } : {}),
    // --disable 1 → the hook is installed switched off.
    ...(opts.disable ? { disable: '1' } : {}),
    ...(opts.guardFailMode === 'closed' ? { guard_fail_mode: 'closed' } : {}),
    ...(opts.memoryMode === 'inject' ? { memory_mode: 'inject' } : {}),
    // Custom tags through three channels (inline KV / JSON file path / JS script path).
    ...(opts.customTags && Object.keys(opts.customTags).length
      ? { custom_tags: opts.customTags }
      : {}),
    ...(opts.customTagsFile?.trim() ? { custom_tags_file: opts.customTagsFile.trim() } : {}),
    ...(opts.customTagsScript?.trim() ? { custom_tags_script: opts.customTagsScript.trim() } : {}),
  };
}

/**
 * Parse the `KEY=value` env prefix baked into a hook command (shellQuote form:
 * single-quoted, embedded quotes as `'\''`; tolerates unquoted and double-quoted
 * values). A tiny scanner instead of a regex so quoted JSON (the PROVON_TRACE_CONFIG
 * value) and escaped quotes decode exactly.
 */
export function parseBakedEnv(cmd: string): Record<string, string> {
  const out: Record<string, string> = {};
  const keyRe = /(?:^|\s)([A-Z][A-Z0-9_]*)=/g;
  let m: RegExpExecArray | null;
  while ((m = keyRe.exec(cmd))) {
    const key = m[1];
    if (!key) continue;
    let i = keyRe.lastIndex;
    let value = '';
    while (i < cmd.length) {
      const ch = cmd[i];
      if (!ch) break;
      if (/\s/.test(ch)) break;
      if (ch === "'" || ch === '"') {
        const end = cmd.indexOf(ch, i + 1);
        if (end === -1) {
          value += cmd.slice(i + 1);
          i = cmd.length;
        } else {
          value += cmd.slice(i + 1, end);
          i = end + 1;
        }
      } else if (ch === '\\' && cmd[i + 1] === "'") {
        value += "'";
        i += 2;
      } else {
        value += ch;
        i += 1;
      }
    }
    out[key] = value;
    keyRe.lastIndex = i;
  }
  return out;
}

/** Whether an element was added by `--append` (preserved across plain re-installs). */
function isAppendElement(el: TraceConfigElement): boolean {
  const v = el.append;
  return v === '1' || v === 1 || v === true;
}

/**
 * Parse the PROVON_TRACE_CONFIG elements baked into one Provon-owned hook
 * command. Guard commands carry a single object; trace commands carry an
 * object or an array when `--append` added targets.
 */
export function hookCommandConfigElements(cmd: string): TraceConfigElement[] {
  return parseConfigElements(parseBakedEnv(cmd)[CONFIG_ENV]);
}

/** Decode a baked PROVON_TRACE_CONFIG value (object or array) into its elements. */
export function parseConfigElements(rawConfig: string | undefined): TraceConfigElement[] {
  if (!rawConfig) return [];
  try {
    const parsed = JSON.parse(rawConfig);
    return (Array.isArray(parsed) ? parsed : [parsed]).filter(
      (el): el is TraceConfigElement => el != null && typeof el === 'object' && !Array.isArray(el),
    );
  } catch {
    return [];
  }
}

/**
 * Every trace reporting target already baked into an existing hooks map.
 * Config-style commands contribute their PROVON_TRACE_CONFIG elements (object or
 * array). Deduped because the same env block is baked into multiple events.
 *
 * Only our TRACE hooks are read — guard commands also bake PROVON_TRACE_CONFIG
 * (for the decision API) but do not report sessions, so they must never enter the
 * trace target list.
 */
export function extractConfigElements(
  events: Record<string, HookEntry[]>,
  target?: AgentCatalogTarget,
): TraceConfigElement[] {
  const elements: TraceConfigElement[] = [];
  const isTrace = isComponentCommand('trace', target);
  const seen = new Set<string>();
  const push = (el: TraceConfigElement): void => {
    if (!Object.keys(el).length) return;
    const key = JSON.stringify(el);
    if (seen.has(key)) return;
    seen.add(key);
    elements.push(el);
  };
  for (const entries of Object.values(events)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      for (const hook of entryHooks(entry)) {
        const cmd = hookCommandText(hook);
        if (!cmd) continue;
        if (!isTrace(cmd)) continue;
        for (const el of hookCommandConfigElements(cmd)) push(el);
      }
    }
  }
  return elements;
}

/**
 * The full PROVON_TRACE_CONFIG element list an install should bake, given what the
 * target hooks file already holds:
 * - plain install: `fresh` becomes the primary (first) element; previously
 *   `--append`ed elements of the existing primary hook are carried over, so a
 *   re-install never silently drops extra reporting targets;
 * - `--append`: every existing primary-hook element is kept and `fresh` joins the
 *   tail marked `append: "1"`.
 */
export function buildConfigElements(
  existing: Record<string, HookEntry[]>,
  fresh: TraceConfigElement,
  append: boolean,
  target?: AgentCatalogTarget,
): TraceConfigElement[] {
  return mergeTraceConfigElements(extractConfigElements(existing, target), fresh, append);
}

/** Merge one fresh reporting target into the already-baked elements. */
export function mergeTraceConfigElements(
  current: readonly TraceConfigElement[],
  fresh: TraceConfigElement,
  append: boolean,
): TraceConfigElement[] {
  if (append) return [...current, { ...fresh, append: '1' }];
  return [fresh, ...current.filter(isAppendElement)];
}

/**
 * The env block baked into every installed TRACE hook command: the single
 * PROVON_TRACE_CONFIG var (object for one target, array for several).
 */
export function traceHookConfigEnv(
  existing: Record<string, HookEntry[]>,
  opts: HookConfigOptions,
  target?: AgentCatalogTarget,
): Record<string, string> {
  const elements = buildConfigElements(
    existing,
    traceConfigElement(opts),
    Boolean(opts.append),
    target,
  );
  const value = elements.length === 1 ? elements[0] : elements;
  return { [CONFIG_ENV]: JSON.stringify(value) };
}

/**
 * The env block baked into every installed GUARD hook command. A guard hook never
 * reports sessions, so it carries exactly the fresh target (project, endpoints,
 * credential, fail mode) and never inherits `--append` reporting targets.
 */
export function guardHookConfigEnv(opts: HookConfigOptions): Record<string, string> {
  return {
    [CONFIG_ENV]: JSON.stringify(traceConfigElement({ ...opts, append: false, disable: false })),
  };
}

// ---------- install-hooks --update-config (configuration patch) ----------

/** Normalize a patch: projectId is an alias of project_id (applied only when
 *  project_id is absent). */
export function normalizeConfigPatch(patch: TraceConfigElement): TraceConfigElement {
  const out = { ...patch };
  if (out.projectId != null && out.project_id == null) out.project_id = out.projectId;
  delete out.projectId;
  return out;
}

/** `{...el, ...patch}`, except a null patch value deletes that key. */
export function mergeConfigPatch(
  el: TraceConfigElement,
  patch: TraceConfigElement,
): TraceConfigElement {
  const out = { ...el };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = value;
  }
  return out;
}

/** The target selector (project_id) carried by a patch; defined only when present. */
export function patchSelector(patch: TraceConfigElement): { projectId: string } | undefined {
  const project = patch.project_id;
  if (project == null) return undefined;
  return { projectId: String(project) };
}

/** Whether an element matches the selector (project_id compared as strings). */
export function elementMatchesSelector(
  el: TraceConfigElement,
  sel: { projectId: string },
): boolean {
  return String(el.project_id ?? el.projectId ?? '') === sel.projectId;
}
