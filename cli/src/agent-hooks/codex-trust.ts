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
import { isProvonOwnedCommand, type HookEntry } from './merge.js';

/** PascalCase event name → snake_case trust-key segment. */
const CODEX_HOOK_EVENT_KEY: Record<string, string> = {
  PreToolUse: 'pre_tool_use',
  PermissionRequest: 'permission_request',
  PostToolUse: 'post_tool_use',
  PreCompact: 'pre_compact',
  PostCompact: 'post_compact',
  SessionStart: 'session_start',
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

const STATE_TABLE_HEADER = '[hooks.state]';
const STATE_TABLE_REGEX = /^\[hooks\.state\]\s*$/m;

/**
 * Read config.toml and return the content BEFORE the [hooks.state] table, the
 * table's key=value lines (as a map), and the content AFTER. If the table doesn't
 * exist, after is empty and the map is empty.
 *
 * We only manage simple `key = "value"` lines inside [hooks.state] — Codex writes
 * trusted_hash as a quoted string, and our keys contain no characters that need
 * bare-key quoting issues (they're paths with colons, so we quote them).
 */
function splitStateTable(content: string): {
  before: string;
  entries: Map<string, string>;
  after: string;
} {
  const match = content.match(STATE_TABLE_REGEX);
  if (!match || match.index === undefined) {
    return { before: content, entries: new Map(), after: '' };
  }
  const headerEnd = match.index + match[0].length;
  // Find the next table header ([...]) after [hooks.state] — that's where our table ends.
  const rest = content.slice(headerEnd);
  const nextTable = rest.search(/^\[[^\]]+\]\s*$/m);
  const tableBody = nextTable >= 0 ? rest.slice(0, nextTable) : rest;
  const after = nextTable >= 0 ? rest.slice(nextTable) : '';

  const entries = new Map<string, string>();
  for (const line of tableBody.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    // Parse: key = "value"  or  "key" = "value"
    const m = trimmed.match(/^"?([^"=]+?)"?\s*=\s*"(.*)"\s*$/);
    if (m && m[1] != null && m[2] != null) {
      entries.set(m[1].replace(/\\"/g, '"'), m[2].replace(/\\"/g, '"'));
    }
  }
  // before includes everything up to and NOT including the [hooks.state] header.
  const before = content.slice(0, match.index);
  return { before, entries, after };
}

function quoteTomlString(value: string): string {
  return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

function serializeStateTable(entries: Map<string, string>): string {
  if (entries.size === 0) return '';
  const lines = [STATE_TABLE_HEADER];
  for (const [key, value] of entries) {
    lines.push(`${quoteTomlString(key)} = ${quoteTomlString(value)}`);
  }
  return lines.join('\n') + '\n';
}

/**
 * Sync Codex trust state: compute the trusted_hash for every Provon-owned hook in
 * hooks.json and write it into ~/.codex/config.toml's [hooks.state] table.
 * Existing non-Provon entries are preserved. Stale Provon entries (for hooks that
 * no longer exist) are removed. Must be called BEFORE writing hooks.json.
 */
export function syncCodexTrustState(
  hooksJsonPath: string,
  hooks: Record<string, HookEntry[]>,
): void {
  const configPath = codexConfigPath(hooksJsonPath);
  const absHooksPath = path.resolve(hooksJsonPath);

  let content = '';
  try {
    content = fs.readFileSync(configPath, 'utf8');
  } catch {
    content = '';
  }

  const { before, entries: existing, after } = splitStateTable(content);

  // Compute desired entries, keyed by the trust key.
  const desired = new Map<string, string>();
  for (const { key, hash } of computeTrustEntries(absHooksPath, hooks)) {
    desired.set(key, hash);
  }

  // Merge: keep existing non-Provon entries, update/add Provon ones, remove stale Provon ones.
  // We identify Provon entries by their key prefix (the hooks.json path) — but since we only
  // manage entries whose key starts with our hooks.json path, we can safely filter.
  const merged = new Map<string, string>();
  for (const [key, value] of existing) {
    if (key.startsWith(absHooksPath + ':')) {
      // Provon-managed entry: only keep if still desired.
      if (desired.has(key)) merged.set(key, desired.get(key)!);
    } else {
      // Foreign entry: preserve verbatim.
      merged.set(key, value);
    }
  }
  // Add any desired entries not already present.
  for (const [key, value] of desired) {
    if (!merged.has(key)) merged.set(key, value);
  }

  // Reassemble.
  const stateTable = serializeStateTable(merged);
  let newContent: string;
  if (stateTable) {
    // Ensure before ends with a newline if non-empty.
    const beforeNorm = before && !before.endsWith('\n') ? before + '\n' : before;
    const afterNorm = after && !after.startsWith('\n') ? '\n' + after : after;
    newContent = beforeNorm + stateTable + afterNorm;
  } else {
    // No state entries at all — remove the table header if it was only ours.
    // If there were foreign entries they'd be in merged, so empty means no [hooks.state] needed.
    newContent = before.trimEnd() + '\n' + (after ? after.replace(/^\n+/, '') : '');
    if (!after) newContent = before.trimEnd() + '\n';
  }

  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, newContent, 'utf8');
}

/**
 * Remove all Provon-managed trust entries from config.toml (called on uninstall).
 * Foreign entries are preserved.
 */
export function clearCodexTrustState(hooksJsonPath: string): void {
  const configPath = codexConfigPath(hooksJsonPath);
  const absHooksPath = path.resolve(hooksJsonPath);

  let content = '';
  try {
    content = fs.readFileSync(configPath, 'utf8');
  } catch {
    return; // nothing to clear
  }

  const { before, entries: existing, after } = splitStateTable(content);
  const merged = new Map<string, string>();
  for (const [key, value] of existing) {
    if (!key.startsWith(absHooksPath + ':')) {
      merged.set(key, value);
    }
  }

  const stateTable = serializeStateTable(merged);
  let newContent: string;
  if (stateTable) {
    const beforeNorm = before && !before.endsWith('\n') ? before + '\n' : before;
    const afterNorm = after && !after.startsWith('\n') ? '\n' + after : after;
    newContent = beforeNorm + stateTable + afterNorm;
  } else {
    newContent = before.trimEnd() + '\n' + (after ? after.replace(/^\n+/, '') : '');
  }

  fs.writeFileSync(configPath, newContent, 'utf8');
}
