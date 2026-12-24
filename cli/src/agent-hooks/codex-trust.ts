// Codex hook trust-state sync. Codex fingerprints every command hook in hooks.json
// (sha256) into ~/.codex/config.toml under
// [hooks.state."<hooksJsonPath>:<snake_event>:<groupIdx>:<hookIdx>"]; on mismatch
// the hook is parked as "pending" until the user manually clicks trust in the Codex
// UI. So every hooks.json writer must land the new trusted_hash in config.toml FIRST,
// then write hooks.json: the transient "old command + new hash" state only makes
// Codex skip the hook once, never prompt.
//
// Hash algorithm mirrors codex-rs/hooks/src/engine/discovery.rs::command_hook_hash:
//   sha256(canonical_json({ event_name, [matcher,] hooks: [{ type, command, timeout, async }] }))
//   - canonical_json = object keys recursively sorted, arrays keep order
//   - unset optional fields are omitted (no null)
//   - async=true handlers are never activated by Codex → no state
//
// This module manages ONLY the [hooks.state] table of config.toml with targeted
// string manipulation — no full TOML parser needed. We preserve all other content
// verbatim and only add/update/remove our managed keys.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  OWNER_ONLY_FILE_MODE,
  isProvonOwnedCommand,
  writeOwnerOnlyFile,
  type HookEntry,
} from './merge.js';

/** PascalCase event name → snake_case trust-key segment. */
const CODEX_HOOK_EVENT_KEY: Record<string, string> = {
  PreToolUse: 'pre_tool_use',
  PermissionRequest: 'permission_request',
  PostToolUse: 'post_tool_use',
  PreCompact: 'pre_compact',
  PostCompact: 'post_compact',
  SessionStart: 'session_start',
  SessionEnd: 'session_end',
  UserPromptSubmit: 'user_prompt_submit',
  Stop: 'stop',
  SubagentStop: 'subagent_stop',
};

/** Default timeout applied by codex-rs discovery when the handler omits one. */
const DEFAULT_TIMEOUT_SEC = 600;

/** Recursively sort object keys; arrays keep their order. */
function normalizeJsonObject(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(normalizeJsonObject);
  if (typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[k] = normalizeJsonObject((value as Record<string, unknown>)[k]);
    }
    return sorted;
  }
  return value;
}

export function commandHookHash(params: {
  snakeEvent: string;
  matcher: string | undefined;
  command: string;
  timeoutSec: number;
}): string {
  const handler: Record<string, unknown> = {
    type: 'command',
    command: params.command,
    timeout: params.timeoutSec,
    async: false,
  };
  const identity: Record<string, unknown> = { event_name: params.snakeEvent, hooks: [handler] };
  if (params.matcher !== undefined) identity.matcher = params.matcher;
  const normalized = JSON.stringify(normalizeJsonObject(identity));
  return 'sha256:' + createHash('sha256').update(normalized).digest('hex');
}

/** Codex config.toml path (global ~/.codex/config.toml). */
function codexConfigPath(hooksJsonPath: string): string {
  return path.join(path.dirname(hooksJsonPath), 'config.toml');
}

/**
 * The trust key for one hook: `<hooksJsonPath>:<snake_event>:<groupIdx>:<hookIdx>`.
 * Uses the absolute hooks.json path so project-level and global installs don't collide.
 */
function trustKey(
  hooksJsonPath: string,
  snakeEvent: string,
  groupIdx: number,
  hookIdx: number,
): string {
  return `${hooksJsonPath}:${snakeEvent}:${groupIdx}:${hookIdx}`;
}

/**
 * Compute all trusted_hash entries that should exist for the current hooks.json.
 * Only covers Provon-owned hooks (other tools' trust entries are left alone).
 */
function computeTrustEntries(
  hooksJsonPath: string,
  hooks: Record<string, HookEntry[]>,
): Array<{ key: string; hash: string }> {
  const entries: Array<{ key: string; hash: string }> = [];
  for (const [event, groups] of Object.entries(hooks)) {
    const snakeEvent = CODEX_HOOK_EVENT_KEY[event];
    if (!snakeEvent || !Array.isArray(groups)) continue;
    groups.forEach((group, groupIdx) => {
      if (!group || !Array.isArray(group.hooks)) return;
      group.hooks.forEach((hook, hookIdx) => {
        if (!hook || hook.type !== 'command' || !hook.command) return;
        if (!isProvonOwnedCommand(hook.command)) return;
        // async:true handlers are never activated by Codex → no trust state needed.
        if (hook.async === true) return;
        const timeoutSec = typeof hook.timeout === 'number' ? hook.timeout : DEFAULT_TIMEOUT_SEC;
        const hash = commandHookHash({
          snakeEvent,
          matcher: group.matcher,
          command: hook.command,
          timeoutSec,
        });
        entries.push({ key: trustKey(hooksJsonPath, snakeEvent, groupIdx, hookIdx), hash });
      });
    });
  }
  return entries;
}

// ---------- Targeted [hooks.state] TOML manipulation ----------

// Codex stores each entry in `hooks.state` as a HookStateToml struct:
//   [hooks.state."<key>"]
//   trusted_hash = "sha256:..."
// A flat `"<key>" = "sha256:..."` entry is rejected by Codex (`invalid type:
// string, expected struct HookStateToml`), so managed entries are always written
// as nested tables. Every other table and foreign hooks.state entry stays intact.

const HOOKS_STATE_PLACEHOLDER = '\u0000provon-hooks-state-placeholder\u0000';

interface TableHeader {
  line: number;
  path: string[];
}

/** Track TOML multiline strings so headers inside them are never misparsed. */
function scanTomlStringState(line: string, initial: '"""' | "'''" | null): '"""' | "'''" | null {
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

function skipInlineWhitespace(text: string, index: number): number {
  let cursor = index;
  while (cursor < text.length && (text[cursor] === ' ' || text[cursor] === '\t')) cursor += 1;
  return cursor;
}

/** Decode a TOML basic string starting at its opening quote. */
function decodeTomlBasicString(
  text: string,
  start: number,
): { value: string; next: number } | null {
  let value = '';
  let index = start + 1;
  while (index < text.length) {
    const char = text[index]!;
    if (char === '"') return { value, next: index + 1 };
    if (char === '\\') {
      const escape = text[index + 1];
      switch (escape) {
        case 'b':
          value += '\b';
          index += 2;
          continue;
        case 't':
          value += '\t';
          index += 2;
          continue;
        case 'n':
          value += '\n';
          index += 2;
          continue;
        case 'f':
          value += '\f';
          index += 2;
          continue;
        case 'r':
          value += '\r';
          index += 2;
          continue;
        case '"':
          value += '"';
          index += 2;
          continue;
        case '\\':
          value += '\\';
          index += 2;
          continue;
        case 'u': {
          const hex = text.slice(index + 2, index + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null;
          value += String.fromCharCode(parseInt(hex, 16));
          index += 6;
          continue;
        }
        case 'U': {
          const hex = text.slice(index + 2, index + 10);
          if (!/^[0-9a-fA-F]{8}$/.test(hex)) return null;
          const codePoint = parseInt(hex, 16);
          if (codePoint > 0x10ffff) return null;
          value += String.fromCodePoint(codePoint);
          index += 10;
          continue;
        }
        default:
          return null;
      }
    }
    value += char;
    index += 1;
  }
  return null;
}

/** Parse one bare or quoted key segment of a table header / key=value line. */
function parseTomlKeySegment(text: string, start: number): { value: string; next: number } | null {
  const char = text[start];
  if (char === '"') return decodeTomlBasicString(text, start);
  if (char === "'") {
    const end = text.indexOf("'", start + 1);
    return end === -1 ? null : { value: text.slice(start + 1, end), next: end + 1 };
  }
  let index = start;
  while (index < text.length && /[A-Za-z0-9_-]/.test(text[index]!)) index += 1;
  return index === start ? null : { value: text.slice(start, index), next: index };
}

/** Parse a `[table.path]` header line; array-of-tables headers return null. */
function parseTableHeaderPath(line: string): string[] | null {
  let index = skipInlineWhitespace(line, 0);
  if (line[index] !== '[' || line[index + 1] === '[') return null;
  index += 1;
  const segments: string[] = [];
  for (;;) {
    index = skipInlineWhitespace(line, index);
    const segment = parseTomlKeySegment(line, index);
    if (!segment) return null;
    segments.push(segment.value);
    index = skipInlineWhitespace(line, segment.next);
    if (line[index] === '.') {
      index += 1;
      continue;
    }
    if (line[index] === ']') {
      index += 1;
      break;
    }
    return null;
  }
  index = skipInlineWhitespace(line, index);
  if (index < line.length && line[index] !== '#') return null;
  return segments;
}

/** Key of a flat `key = ...` line (legacy `[hooks.state]` entries). */
function parseFlatStateKey(line: string): string | null {
  let index = skipInlineWhitespace(line, 0);
  if (index >= line.length || line[index] === '#') return null;
  const segment = parseTomlKeySegment(line, index);
  if (!segment) return null;
  index = skipInlineWhitespace(line, segment.next);
  return line[index] === '=' ? segment.value : null;
}

function quoteTomlString(value: string): string {
  let escaped = '';
  for (const char of value) {
    switch (char) {
      case '\\':
        escaped += '\\\\';
        break;
      case '"':
        escaped += '\\"';
        break;
      case '\b':
        escaped += '\\b';
        break;
      case '\t':
        escaped += '\\t';
        break;
      case '\n':
        escaped += '\\n';
        break;
      case '\f':
        escaped += '\\f';
        break;
      case '\r':
        escaped += '\\r';
        break;
      default: {
        const code = char.codePointAt(0)!;
        escaped += code < 0x20 || code === 0x7f ? `\\u${code.toString(16).padStart(4, '0')}` : char;
      }
    }
  }
  return `"${escaped}"`;
}

function renderManagedStateEntries(entries: ReadonlyArray<{ key: string; hash: string }>): string {
  return entries
    .map(
      ({ key, hash }) =>
        `[hooks.state.${quoteTomlString(key)}]\ntrusted_hash = ${quoteTomlString(hash)}`,
    )
    .join('\n');
}

function joinWithStateBlock(beforeText: string, afterText: string, block: string): string {
  const before = beforeText.replace(/\s+$/, '');
  const after = afterText.replace(/^(?:[ \t]*\n)+/, '');
  if (!block) {
    if (before && after) return `${before}\n\n${after}`;
    if (before) return `${before}\n`;
    return after;
  }
  if (before && after) return `${before}\n\n${block}\n\n${after}`;
  if (before) return `${before}\n\n${block}\n`;
  if (after) return `${block}\n\n${after}`;
  return `${block}\n`;
}

/**
 * Sync Codex trust state: compute the trusted_hash for every Provon-owned hook in
 * hooks.json and write the nested `[hooks.state."<key>"]` tables into
 * ~/.codex/config.toml. Existing foreign entries and all other tables are
 * preserved; stale Provon entries are removed. Must be called BEFORE writing
 * hooks.json.
 */
export function syncCodexTrustState(
  hooksJsonPath: string,
  hooks: Record<string, HookEntry[]>,
): void {
  const configPath = codexConfigPath(hooksJsonPath);
  const absHooksPath = path.resolve(hooksJsonPath);
  const managedPrefix = absHooksPath + ':';

  let content = '';
  let configExists = false;
  try {
    content = fs.readFileSync(configPath, 'utf8');
    configExists = true;
  } catch {
    content = '';
  }

  const desired: Array<{ key: string; hash: string }> = [];
  for (const { key, hash } of computeTrustEntries(absHooksPath, hooks)) {
    desired.push({ key, hash });
  }

  const lineEnding = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r\n|\n/);
  const headers: TableHeader[] = [];
  const startsInsideString: boolean[] = [];
  let stringState: '"""' | "'''" | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    startsInsideString[index] = stringState !== null;
    if (stringState === null) {
      const tablePath = parseTableHeaderPath(line);
      if (tablePath) headers.push({ line: index, path: tablePath });
    }
    stringState = scanTomlStringState(line, stringState);
  }

  const removeLines = new Set<number>();
  const anchorCandidates: number[] = [];
  let keptContainerEnd: number | null = null;

  for (let headerIndex = 0; headerIndex < headers.length; headerIndex += 1) {
    const header = headers[headerIndex]!;
    const tablePath = header.path;
    if (tablePath[0] !== 'hooks' || tablePath[1] !== 'state' || tablePath.length < 2) continue;
    const start = header.line;
    const end = headers[headerIndex + 1]?.line ?? lines.length;

    if (tablePath.length === 2) {
      // [hooks.state] container: legacy flat entries live here as key = "hash".
      const keptBody: string[] = [];
      const managedIndexes: number[] = [];
      for (let index = start + 1; index < end; index += 1) {
        const key = parseFlatStateKey(lines[index] ?? '');
        if (key !== null && key.startsWith(managedPrefix)) managedIndexes.push(index);
        else keptBody.push(lines[index] ?? '');
      }
      if (keptBody.some((line) => line.trim() !== '')) {
        for (const index of managedIndexes) removeLines.add(index);
        keptContainerEnd = end;
      } else {
        for (let index = start; index < end; index += 1) removeLines.add(index);
        anchorCandidates.push(start);
      }
      continue;
    }

    if (tablePath[2] !== undefined && tablePath[2].startsWith(managedPrefix)) {
      // Keep trailing blank lines and comments that precede the next table.
      let bodyEnd = end;
      while (bodyEnd > start + 1) {
        const index = bodyEnd - 1;
        if (startsInsideString[index]) break;
        const trimmed = (lines[index] ?? '').trim();
        if (trimmed !== '' && !trimmed.startsWith('#')) break;
        bodyEnd -= 1;
      }
      for (let index = start; index < bodyEnd; index += 1) removeLines.add(index);
      anchorCandidates.push(start);
    }
    // Foreign nested entries stay untouched in place.
  }

  if (removeLines.size === 0 && desired.length === 0) {
    if (configExists) {
      try {
        fs.chmodSync(configPath, OWNER_ONLY_FILE_MODE);
      } catch {
        /* best-effort */
      }
    }
    return;
  }

  const block = renderManagedStateEntries(desired);
  let newContent: string;
  if (anchorCandidates.length === 0 && keptContainerEnd === null) {
    // No existing hooks.state section: append the managed tables at the end.
    const normalizedContent = lines.join('\n');
    if (!block) {
      newContent = normalizedContent;
    } else {
      const trimmed = normalizedContent.replace(/\s+$/, '');
      newContent = trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
    }
  } else {
    const anchorLine =
      anchorCandidates.length > 0 ? Math.min(...anchorCandidates) : keptContainerEnd!;
    const output: string[] = [];
    let inserted = false;
    for (let index = 0; index < lines.length; index += 1) {
      if (!inserted && index === anchorLine) {
        output.push(HOOKS_STATE_PLACEHOLDER);
        inserted = true;
      }
      if (removeLines.has(index)) continue;
      output.push(lines[index] ?? '');
    }
    if (!inserted) output.push(HOOKS_STATE_PLACEHOLDER);
    const rawOutput = output.join('\n');
    const placeholderIndex = rawOutput.indexOf(HOOKS_STATE_PLACEHOLDER);
    const beforeText = rawOutput.slice(0, placeholderIndex);
    const afterText = rawOutput.slice(placeholderIndex + HOOKS_STATE_PLACEHOLDER.length);
    newContent = joinWithStateBlock(beforeText, afterText, block);
  }

  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  writeOwnerOnlyFile(
    configPath,
    lineEnding === '\n' ? newContent : newContent.replace(/\n/g, lineEnding),
  );
}
