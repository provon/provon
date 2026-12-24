import type { JsonValue } from '@provon/telemetry-schema/json';

export type AgentTranscriptSource =
  | 'claude-code'
  | 'codebuddy'
  | 'codex'
  | 'copilot'
  | 'cursor'
  | 'droid'
  | 'pi'
  | 'qwen'
  | 'antigravity'
  | 'hermes'
  | 'kimi'
  | 'minimax'
  | 'trae'
  | 'workbuddy'
  | 'generic';

export type AgentTranscriptEventKind =
  | 'message'
  | 'reasoning'
  | 'tool_call'
  | 'tool_result'
  | 'lifecycle'
  | 'unknown';

export type AgentTranscriptRole = 'system' | 'user' | 'assistant' | 'tool';

/**
 * Semantic lifecycle records that change the conversation's shape rather than
 * carrying a message: context compaction, message splice/delete, permission
 * mode changes. The full sanitized record stays in `attributes`.
 */
export type AgentTranscriptLifecycleType =
  | 'context_compaction'
  | 'compaction_boundary'
  | 'message_splice'
  | 'permission_mode'
  | 'lifecycle_record';

export interface AgentTranscriptEventLocation {
  path?: string;
  line?: number;
}

export interface AgentTranscriptTokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
  cacheCreationInputTokens?: number;
  cacheReadInputTokens?: number;
}

export interface AgentTranscriptEvent {
  id: string;
  /** Canonical id of the source record (JSONL line) this item was projected from. */
  recordKey?: string | null;
  parentId: string | null;
  kind: AgentTranscriptEventKind;
  lifecycleType?: AgentTranscriptLifecycleType | null;
  role: AgentTranscriptRole | null;
  timestampMs: number | null;
  text: string | null;
  toolName: string | null;
  toolCallId: string | null;
  toolArguments: JsonValue | null;
  toolResult: JsonValue | null;
  status: 'ok' | 'error' | 'unset';
  model: string | null;
  requestId: string | null;
  cwd: string | null;
  version: string | null;
  location: AgentTranscriptEventLocation;
  attributes: Record<string, JsonValue>;
  usage: AgentTranscriptTokenUsage;
}

export interface AgentTranscript {
  source: AgentTranscriptSource;
  sessionId: string;
  conversationId: string;
  traceId: string;
  projectPath: string | null;
  cwd: string | null;
  startedAtMs: number;
  endedAtMs: number;
  sourceFiles: string[];
  attributes: Record<string, JsonValue>;
  events: AgentTranscriptEvent[];
  warnings: string[];
}
