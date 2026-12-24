import { isRecord } from './json.js';
import type { PendingToolAction, PendingToolCallKind, PendingToolNetworkTarget } from './types.js';

/**
 * Shared host-tool interpretation for hook clients. The CLI and dsh must hash
 * and classify the same pending action identically; keeping these tables in
 * guardrails prevents host-specific drift.
 */

const SHELL_TOOLS = new Set([
  'bash',
  'shell',
  'shell_command',
  'exec',
  'exec_command',
  'exec_command_tool',
  'run_terminal_cmd',
  'terminal',
  'run_command',
  'runcommand',
  'execute',
  'run_shell_command',
  'run_code',
]);

const FILE_WRITE_TOOLS = new Set([
  'write',
  'edit',
  'multiedit',
  'apply_patch',
  'str_replace_editor',
  'write_file',
  'edit_file',
  'create_file',
  'notebookedit',
  'notebook_edit',
  'patch',
  'code_action',
]);

const NETWORK_TOOLS = new Set([
  'webfetch',
  'web_fetch',
  'websearch',
  'web_search',
  'search_web',
  'fetch',
  'fetchurl',
  'http',
]);

export function pendingToolCallKind(toolName: string): PendingToolCallKind {
  if (toolName.startsWith('mcp__')) return 'mcp';
  const name = toolName.toLowerCase();
  if (SHELL_TOOLS.has(name)) return 'shell';
  if (FILE_WRITE_TOOLS.has(name)) return 'file_write';
  if (NETWORK_TOOLS.has(name)) return 'network';
  if (name === 'askuserquestion' || name === 'request_permissions' || name === 'requestpermissions')
    return 'permissions';
  return 'native_tool';
}

export function mcpToolTarget(toolName: string): { server: string; tool?: string } | null {
  const parts = toolName.split('__');
  if (parts.length < 3 || parts[0] !== 'mcp') return null;
  const server = parts[1];
  const tool = parts.slice(2).join('__');
  return server ? { server, ...(tool ? { tool } : {}) } : null;
}

export function networkToolTarget(argumentsValue: unknown): PendingToolNetworkTarget | null {
  if (!isRecord(argumentsValue)) return null;
  const raw = argumentsValue.url ?? argumentsValue.host;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
    return {
      host: url.host,
      protocol: url.protocol.replace(':', ''),
      ...(url.port ? { port: Number(url.port) } : {}),
    };
  } catch {
    return { host: raw.trim().slice(0, 1024) };
  }
}

export function fileWriteTargets(argumentsValue: unknown): string[] {
  if (!isRecord(argumentsValue)) return [];
  return ['file_path', 'path', 'notebook_path', 'target_file', 'Path']
    .map((key) => argumentsValue[key])
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .slice(0, 32);
}

export interface PendingToolCallInput {
  toolName: string;
  arguments: unknown;
  cwd?: string;
}

export function pendingToolCall(input: PendingToolCallInput): PendingToolAction {
  const mcp = mcpToolTarget(input.toolName);
  const network = networkToolTarget(input.arguments);
  const declared = pendingToolCallKind(input.toolName);
  const kind: PendingToolCallKind =
    (declared === 'mcp' && !mcp) || (declared === 'network' && !network) ? 'native_tool' : declared;
  const files = kind === 'file_write' ? fileWriteTargets(input.arguments) : [];
  return {
    kind,
    name: input.toolName,
    arguments: input.arguments ?? {},
    ...(input.cwd ? { cwd: input.cwd } : {}),
    ...(kind === 'mcp' && mcp ? { mcp } : {}),
    ...(kind === 'network' && network ? { network } : {}),
    ...(files.length > 0 ? { files } : {}),
    argumentsTruncated: false,
  };
}
