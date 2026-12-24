// Install Kimi Code CLI hooks into `~/.kimi-code/config.toml` (`$KIMI_CODE_HOME`).
// Kimi declares hooks through `[[hooks]]` array-of-tables entries (event, optional
// matcher, command, timeout) and accepts no project-level hook file, so installs
// are always user-scoped. The editor preserves the rest of the TOML file
// byte-for-byte and only rewrites Provon-owned `[[hooks]]` tables.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import {
  buildHookInvokeCommand,
  componentReplacePredicate,
  guardHookConfigEnv,
  traceHookConfigEnv,
  writeOwnerOnlyFile,
  type HookCommand,
  type HookComponent,
  type HookConfigOptions,
  type HookEntry,
  type UninstallResult,
} from './merge.js';

export interface KimiInstallOptions extends HookConfigOptions {
  /** Accepted for CLI parity; Kimi has no project-level hook config file. */
  projectDir?: string;
}

export interface KimiInstallResult {
  target: 'kimi';
  configPath: string;
  scope: 'global';
  notice?: string;
  /** A pre-existing unparseable config was preserved at this backup path. */
  configBackup?: string | null;
}

interface HookEventSpec {
  event: string;
  timeout: number;
}

const TRACE_EVENTS: readonly HookEventSpec[] = [
  { event: 'PostToolUse', timeout: 30 },
  { event: 'PostToolUseFailure', timeout: 30 },
  { event: 'Stop', timeout: 30 },
  { event: 'StopFailure', timeout: 30 },
  { event: 'SubagentStop', timeout: 30 },
  { event: 'PreCompact', timeout: 15 },
  { event: 'PostCompact', timeout: 30 },
  { event: 'SessionStart', timeout: 10 },
  { event: 'SessionEnd', timeout: 30 },
];

const MEMORY_RECALL_EVENT: HookEventSpec = { event: 'UserPromptSubmit', timeout: 10 };

function kimiHomeDir(): string {
  const configured = process.env.KIMI_CODE_HOME?.trim();
  return configured && path.isAbsolute(configured)
    ? configured
    : path.join(os.homedir(), '.kimi-code');
}

/** Kimi config path: always the user-level `~/.kimi-code/config.toml`. */
export function kimiConfigPath(_projectDir?: string): string {
  return path.join(kimiHomeDir(), 'config.toml');
}

/** Whether Kimi's global config directory exists. */
export function kimiConfigPresent(): boolean {
  try {
    return fs.existsSync(kimiHomeDir());
  } catch {
    return false;
  }
}

/** Hook invoke token for a Kimi event (`PostToolUse` → `postToolUse`). */
function hookToken(eventName: string): string {
  return eventName.length > 0 ? `${eventName[0]!.toLowerCase()}${eventName.slice(1)}` : eventName;
}

function splitLines(text: string): string[] {
  return text.split('\n');
}

/** Scan the file and split top-level `[[hooks]]` tables (multiline-string aware). */
function findHookBlocks(lines: readonly string[]): { start: number; end: number; text: string }[] {
  const headers: number[] = [];
  let multiline: '"""' | "'''" | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (multiline === null && /^\s*\[\[hooks\]\]\s*(?:#.*)?$/.test(line)) {
      headers.push(index);
    }
    multiline = scanMultilineState(line, multiline);
  }
  const blocks: { start: number; end: number; text: string }[] = [];
  for (let i = 0; i < headers.length; i += 1) {
    const start = headers[i]!;
    let end = headers[i + 1] ?? lines.length;
    // A later table header (not `[[hooks]]`) also terminates the block.
    let scanState: '"""' | "'''" | null = null;
    for (let index = start + 1; index < end; index += 1) {
      const line = lines[index] ?? '';
      if (scanState === null && /^\s*\[/.test(line)) {
        end = index;
        break;
      }
      scanState = scanMultilineState(line, scanState);
    }
    blocks.push({ start, end, text: lines.slice(start, end).join('\n') });
  }
  return blocks;
}

/** Track whether a line opens/closes a TOML multiline string. */
function scanMultilineState(line: string, initial: '"""' | "'''" | null): '"""' | "'''" | null {
  let state = initial;
  let index = 0;
  while (index < line.length) {
    if (state !== null) {
      const close = line.indexOf(state, index);
      if (close === -1) return state;
      index = close + 3;
      state = null;
      continue;
    }
    const char = line[index]!;
    if (char === '#') return null;
    if (char === '"' || char === "'") {
      const triple = char.repeat(3);
      if (line.startsWith(triple, index)) {
        state = triple as '"""' | "'''";
        index += 3;
        continue;
      }
      // Single-line string: skip to its closing quote, honouring escapes.
      let cursor = index + 1;
      while (cursor < line.length) {
        if (char === '"' && line[cursor] === '\\') {
          cursor += 2;
          continue;
        }
        if (line[cursor] === char) break;
        cursor += 1;
      }
      index = cursor + 1;
      continue;
    }
    index += 1;
  }
  return state;
}

function parseBlockEntries(blockText: string): Record<string, unknown>[] {
  try {
    const parsed = parseToml(blockText) as { hooks?: unknown };
    if (Array.isArray(parsed.hooks)) {
      return parsed.hooks.filter(
        (entry): entry is Record<string, unknown> =>
          entry != null && typeof entry === 'object' && !Array.isArray(entry),
      );
    }
  } catch {
    /* malformed user block: leave untouched */
  }
  return [];
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function renderHookBlock(entry: { event: string; command: string; timeout: number }): string {
  return [
    '[[hooks]]',
    `event = ${tomlString(entry.event)}`,
    `command = ${tomlString(entry.command)}`,
    `timeout = ${entry.timeout}`,
  ].join('\n');
}

function backupIfUnparseable(file: string, text: string): string | null {
  if (!text.trim()) return null;
  try {
    parseToml(text);
    return null;
  } catch {
    const backup = `${file}.corrupt-${Date.now()}.bak`;
    try {
      writeOwnerOnlyFile(backup, text);
      return backup;
    } catch {
      return null;
    }
  }
}

function writeTextAndTouch(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeOwnerOnlyFile(file, text);
  try {
    const now = Date.now() / 1000;
    fs.utimesSync(file, now, now);
  } catch {
    /* mtime bump is best-effort */
  }
}

export function installKimiHooks(
  opts: KimiInstallOptions,
  component: HookComponent,
): KimiInstallResult {
  const configPath = kimiConfigPath(opts.projectDir);
  const existingText = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : '';
  const configBackup = backupIfUnparseable(configPath, existingText);
  const sourceText = configBackup ? '' : existingText;
  const lines = splitLines(sourceText);
  const blocks = findHookBlocks(lines);
  const shouldRemove = componentReplacePredicate(component);
  const removable = new Set<number>();
  // Build the existing event map for trace config inheritance (`--append`).
  const existingEvents: Record<string, HookEntry[]> = {};
  for (const block of blocks) {
    const records = parseBlockEntries(block.text);
    const ours = records.some(
      (record) => typeof record.command === 'string' && shouldRemove(record.command),
    );
    if (ours) removable.add(block.start);
    for (const record of records) {
      const event = record.event;
      const command = record.command;
      if (typeof event !== 'string' || typeof command !== 'string') continue;
      const entry: HookEntry = {
        ...(typeof record.matcher === 'string' ? { matcher: record.matcher } : {}),
        hooks: [
          {
            type: 'command',
            command,
            ...(typeof record.timeout === 'number' ? { timeout: record.timeout } : {}),
          },
        ],
      };
      (existingEvents[event] ??= []).push(entry);
    }
  }

  const env =
    component === 'guard' ? guardHookConfigEnv(opts) : traceHookConfigEnv(existingEvents, opts);
  const invoke = (event: string) => buildHookInvokeCommand(env, 'kimi', hookToken(event));

  const additions: Array<{ event: string; command: string; timeout: number }> = [];
  if (component === 'guard') {
    additions.push({ event: 'PreToolUse', command: invoke('PreToolUse'), timeout: 10 });
  } else {
    for (const spec of TRACE_EVENTS) {
      additions.push({
        event: spec.event,
        command: invoke(spec.event),
        timeout: spec.timeout,
      });
    }
    if (opts.memoryMode === 'inject') {
      additions.push({
        event: MEMORY_RECALL_EVENT.event,
        command: invoke(MEMORY_RECALL_EVENT.event),
        timeout: MEMORY_RECALL_EVENT.timeout,
      });
    }
  }

  const removalSet = new Set<number>();
  for (const block of blocks) {
    if (removable.has(block.start)) {
      for (let line = block.start; line < block.end; line += 1) removalSet.add(line);
    }
  }
  const retainedLines: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (removalSet.has(index)) continue;
    retainedLines.push(lines[index] ?? '');
  }
  let retained = retainedLines.join('\n');
  if (retained.trim()) retained = retained.replace(/\s+$/, '');
  const appended = additions.map(renderHookBlock).join('\n\n');
  const nextText = [retained, appended].filter(Boolean).join('\n\n') + '\n';
  writeTextAndTouch(configPath, nextText);

  return {
    target: 'kimi',
    configPath,
    scope: 'global',
    ...(opts.projectDir
      ? {
          notice:
            'Kimi Code hooks are configured only in the user-level config.toml; --project-dir was ignored.',
        }
      : {}),
    configBackup,
  };
}

export function uninstallKimiHooks(
  opts: { projectDir?: string },
  component: HookComponent,
): UninstallResult {
  const configPath = kimiConfigPath(opts.projectDir);
  if (!fs.existsSync(configPath)) {
    return { target: 'kimi', path: configPath, scope: 'global', existed: false, removed: 0 };
  }
  const text = fs.readFileSync(configPath, 'utf8');
  const lines = splitLines(text);
  const blocks = findHookBlocks(lines);
  const shouldRemove = componentReplacePredicate(component);
  const removalSet = new Set<number>();
  let removed = 0;
  for (const block of blocks) {
    const records = parseBlockEntries(block.text);
    const matches = records.filter((record) => {
      const command = record.command;
      return typeof command === 'string' && shouldRemove(command);
    });
    if (matches.length === 0) continue;
    removed += matches.length;
    for (let line = block.start; line < block.end; line += 1) removalSet.add(line);
  }
  if (removed > 0) {
    const retained = lines.filter((_line, index) => !removalSet.has(index)).join('\n');
    writeTextAndTouch(configPath, retained.replace(/\s+$/, '') + '\n');
  }
  return { target: 'kimi', path: configPath, scope: 'global', existed: true, removed };
}

/** Read Kimi hook entries from config.toml in the shared HookEntry event map shape. */
export function kimiHookEvents(file: string): Record<string, HookEntry[]> {
  let parsed: { hooks?: unknown };
  try {
    parsed = parseToml(fs.readFileSync(file, 'utf8')) as { hooks?: unknown };
  } catch {
    return {};
  }
  const events: Record<string, HookEntry[]> = {};
  if (!Array.isArray(parsed.hooks)) return events;
  for (const raw of parsed.hooks) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    const event = typeof record.event === 'string' ? record.event : null;
    const command = typeof record.command === 'string' ? record.command : null;
    if (!event || !command) continue;
    const hook: HookCommand = {
      type: 'command',
      command,
      ...(typeof record.timeout === 'number' ? { timeout: record.timeout } : {}),
    };
    const entry: HookEntry = {
      ...(typeof record.matcher === 'string' ? { matcher: record.matcher } : {}),
      hooks: [hook],
    };
    (events[event] ??= []).push(entry);
  }
  return events;
}
