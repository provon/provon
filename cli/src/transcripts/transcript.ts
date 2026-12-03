import type { JsonValue } from '@provon/telemetry-schema/json';

export type AgentTranscriptSource = 'claude-code' | 'codex' | 'pi' | 'generic';

export type AgentTranscriptEventKind =
  | 'message'
  | 'reasoning'
  | 'tool_call'
  | 'tool_result'
  | 'unknown';

export type AgentTranscriptRole = 'system' | 'user' | 'assistant' | 'tool';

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
  parentId: string | null;
  kind: AgentTranscriptEventKind;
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
