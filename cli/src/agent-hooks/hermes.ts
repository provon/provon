// Install Hermes Agent shell hooks into `~/.hermes/config.yaml` (`$HERMES_HOME`).
//
// Hermes runs `hooks.<event>[].command` via shlex.split + Popen(shell=False), so
// environment assignments cannot live inline in the configured command. Provon
// writes small executable wrappers under `~/.hermes/agent-hooks/provon-*.sh`
// that export the baked Provon environment and exec the launcher; the YAML entry
// is `<wrapper> hook invoke hermes <event>`. The YAML document is edited through
// the comment-preserving `yaml` Document API so unrelated settings stay intact.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, parseDocument } from 'yaml';
import {
  CONFIG_ENV,
  OWNER_ONLY_EXECUTABLE_MODE,
  componentReplacePredicate,
  guardHookConfigEnv,
  hookLaunchArgv,
  mergeHookEvents,
  mergeTraceConfigElements,
  parseBakedEnv,
  parseConfigElements,
  removeOwnedHooksFromEvents,
  shellQuote,
  stableNodeExecutable,
  traceConfigElement,
  writeOwnerOnlyFile,
  type HookComponent,
  type HookConfigOptions,
  type HookEntry,
  type TraceConfigElement,
  type UninstallResult,
} from './merge.js';

export interface HermesInstallOptions extends HookConfigOptions {
  /** Accepted for CLI parity; Hermes hooks live in the profile config.yaml. */
  projectDir?: string;
}

export interface HermesInstallResult {
  target: 'hermes';
  configPath: string;
  scriptPath: string;
  scope: 'global';
  notice?: string;
  /** A pre-existing unparseable config was preserved at this backup path. */
  configBackup?: string | null;
}

interface HermesHookEntry {
  command: string;
  matcher?: string;
  timeout?: number;
  fail_closed?: boolean;
  [key: string]: unknown;
}

function hermesHomeDir(): string {
  const configured = process.env.HERMES_HOME?.trim();
  return configured && path.isAbsolute(configured)
    ? configured
    : path.join(os.homedir(), '.hermes');
}

/** Hermes profile config path (`$HERMES_HOME/config.yaml`). */
export function hermesConfigPath(_projectDir?: string): string {
  return path.join(hermesHomeDir(), 'config.yaml');
}

/** Provon wrapper script for one component under `~/.hermes/agent-hooks/`. */
export function hermesScriptPath(component: HookComponent): string {
  return path.join(hermesHomeDir(), 'agent-hooks', `provon-${component}.sh`);
}

/** Whether Hermes' home directory exists. */
export function hermesConfigPresent(): boolean {
  try {
    return fs.existsSync(hermesHomeDir());
  } catch {
    return false;
  }
}

function hermesCommand(component: HookComponent, runtimeEvent: string): string {
  return `${shellQuote(hermesScriptPath(component))} hook invoke hermes ${runtimeEvent}`;
}

interface ParsedHermesConfig {
  doc: ReturnType<typeof parseDocument>;
  events: Record<string, HermesHookEntry[]>;
  backup: string | null;
}

function parseConfigFile(file: string): ParsedHermesConfig {
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  let backup: string | null = null;
  let doc = text.trim() ? parseDocument(text) : parseDocument('{}');
  if (doc.errors.length > 0) {
    backup = `${file}.corrupt-${Date.now()}.bak`;
    try {
      writeOwnerOnlyFile(backup, text);
    } catch {
      backup = null;
    }
    doc = parseDocument('{}');
  }
  const plain = doc.toJS() as Record<string, unknown> | null;
  const hooks = plain && typeof plain === 'object' ? plain.hooks : undefined;
  const events: Record<string, HermesHookEntry[]> = {};
  if (hooks && typeof hooks === 'object' && !Array.isArray(hooks)) {
    for (const [event, entries] of Object.entries(hooks as Record<string, unknown>)) {
      if (!Array.isArray(entries)) continue;
      events[event] = entries
        .filter(
          (entry): entry is HermesHookEntry =>
            entry != null && typeof entry === 'object' && !Array.isArray(entry),
        )
        .map((entry) => entry as HermesHookEntry);
    }
  }
  return { doc, events, backup };
}

function applyEvents(doc: ReturnType<typeof parseDocument>, events: Record<string, unknown>): void {
  for (const [event, entries] of Object.entries(events)) {
    if (Array.isArray(entries) && entries.length === 0) {
      doc.deleteIn(['hooks', event]);
    } else {
      doc.setIn(['hooks', event], entries);
    }
  }
  const plain = doc.toJS() as Record<string, unknown> | null;
  const remaining = plain?.hooks;
  if (
    remaining === undefined ||
    remaining === null ||
    (typeof remaining === 'object' &&
      !Array.isArray(remaining) &&
      Object.keys(remaining).length === 0)
  ) {
    doc.deleteIn(['hooks']);
  }
}

function writeDocument(file: string, doc: ReturnType<typeof parseDocument>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = String(doc);
  writeOwnerOnlyFile(file, text.endsWith('\n') ? text : `${text}\n`);
  try {
    const now = Date.now() / 1000;
    fs.utimesSync(file, now, now);
  } catch {
    /* mtime bump is best-effort */
  }
}

function configElementsFromScript(scriptPath: string): TraceConfigElement[] {
  try {
    const text = fs.readFileSync(scriptPath, 'utf8');
    return parseConfigElements(parseBakedEnv(text)[CONFIG_ENV]);
  } catch {
    return [];
  }
}

/** Baked trace config elements carried by an installed Hermes wrapper script. */
export function hermesScriptConfigElements(component: HookComponent): TraceConfigElement[] {
  return configElementsFromScript(hermesScriptPath(component));
}

function writeWrapperScript(component: HookComponent, env: Record<string, string>): string {
  const scriptPath = hermesScriptPath(component);
  const nodeDir = path.dirname(stableNodeExecutable());
  const launcher = hookLaunchArgv().map(shellQuote).join(' ');
  const lines = [
    '#!/bin/sh',
    `# Provon Hermes ${component} hook — PROVON_TRACE_HOOK`,
    '# Generated by `provon`; re-running regenerates it and `provon hook uninstall` removes it.',
    `PATH=${shellQuote(nodeDir)}:"$PATH"`,
    'export PATH',
  ];
  for (const [key, value] of Object.entries(env)) {
    lines.push(`${key}=${shellQuote(value)}`, `export ${key}`);
  }
  lines.push(`exec ${launcher} "$@"`);
  fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
  writeOwnerOnlyFile(scriptPath, `${lines.join('\n')}\n`, OWNER_ONLY_EXECUTABLE_MODE);
  return scriptPath;
}

export function installHermesHooks(
  opts: HermesInstallOptions,
  component: HookComponent,
): HermesInstallResult {
  const configPath = hermesConfigPath(opts.projectDir);
  const parsed = parseConfigFile(configPath);
  const existingEvents = parsed.events as unknown as Record<string, HookEntry[]>;
  const shouldRemove = componentReplacePredicate(component);

  let env: Record<string, string>;
  if (component === 'guard') {
    env = guardHookConfigEnv(opts);
  } else {
    const current = configElementsFromScript(hermesScriptPath(component));
    const elements = mergeTraceConfigElements(
      current,
      traceConfigElement(opts),
      Boolean(opts.append),
    );
    const value = elements.length === 1 ? elements[0] : elements;
    env = { [CONFIG_ENV]: JSON.stringify(value) };
  }
  const scriptPath = writeWrapperScript(component, env);

  const additions: Record<string, HookEntry[]> = {};
  if (component === 'guard') {
    additions.pre_tool_call = [
      {
        command: hermesCommand('guard', 'preToolUse'),
        timeout: 10,
        ...(opts.guardFailMode === 'closed' ? { fail_closed: true } : {}),
      } as unknown as HookEntry,
    ];
  } else {
    additions.pre_llm_call = [
      { command: hermesCommand('trace', 'preLlmCall'), timeout: 30 } as unknown as HookEntry,
    ];
    additions.post_llm_call = [
      { command: hermesCommand('trace', 'postLlmCall'), timeout: 30 } as unknown as HookEntry,
    ];
  }

  const merged = mergeHookEvents(existingEvents, additions, shouldRemove);
  applyEvents(parsed.doc, merged);
  writeDocument(configPath, parsed.doc);

  return {
    target: 'hermes',
    configPath,
    scriptPath,
    scope: 'global',
    ...(opts.projectDir
      ? {
          notice: 'Hermes hooks live in the profile config.yaml; --project-dir was ignored.',
        }
      : {}),
    configBackup: parsed.backup,
  };
}

export function uninstallHermesHooks(
  opts: { projectDir?: string },
  component: HookComponent,
): UninstallResult {
  const configPath = hermesConfigPath(opts.projectDir);
  if (!fs.existsSync(configPath)) {
    return { target: 'hermes', path: configPath, scope: 'global', existed: false, removed: 0 };
  }
  const parsed = parseConfigFile(configPath);
  const existingEvents = parsed.events as unknown as Record<string, HookEntry[]>;
  const { events, removed } = removeOwnedHooksFromEvents(
    existingEvents,
    componentReplacePredicate(component),
  );
  if (removed > 0) {
    for (const event of Object.keys(parsed.events)) {
      if (!(event in events)) parsed.doc.deleteIn(['hooks', event]);
    }
    applyEvents(parsed.doc, events);
    writeDocument(configPath, parsed.doc);
    const scriptPath = hermesScriptPath(component);
    const stillReferenced = Object.values(events).some(
      (entries) =>
        Array.isArray(entries) &&
        entries.some((entry) =>
          String((entry as unknown as HermesHookEntry).command ?? '').includes(scriptPath),
        ),
    );
    if (!stillReferenced && fs.existsSync(scriptPath)) {
      try {
        const content = fs.readFileSync(scriptPath, 'utf8');
        if (content.includes('PROVON_TRACE_HOOK')) fs.unlinkSync(scriptPath);
      } catch {
        /* best-effort */
      }
    }
  }
  return { target: 'hermes', path: configPath, scope: 'global', existed: true, removed };
}

/** Read Hermes shell-hook entries from config.yaml in the shared event-map shape. */
export function hermesHookEvents(file: string): Record<string, HookEntry[]> {
  let data: unknown;
  try {
    data = parseYaml(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const hooks = (data as Record<string, unknown>).hooks;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return {};
  const events: Record<string, HookEntry[]> = {};
  for (const [event, entries] of Object.entries(hooks as Record<string, unknown>)) {
    if (!Array.isArray(entries)) continue;
    events[event] = entries.filter(
      (entry): entry is HermesHookEntry =>
        entry != null && typeof entry === 'object' && !Array.isArray(entry),
    ) as unknown as HookEntry[];
  }
  return events;
}
