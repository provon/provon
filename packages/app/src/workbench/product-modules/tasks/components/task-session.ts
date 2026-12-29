import type { AgentTaskRun } from '@provon/tasks/tasks';
import type { ApiClient } from '$lib/api/client';
import { listConversations } from '$lib/api/traces';
import { encodeCustomTimeRange } from '@provon/observability/time-range';

const RUN_CLOCK_PADDING_MS = 24 * 60 * 60 * 1000;
const CONVERSATION_SEARCH_LIMIT = 50;

/**
 * Conversation ids a task run's agent session can have in telemetry.
 *
 * Transcript ingest writes `${source}:${sessionId}` (for example
 * `claude-code:<id>` / `codex:<id>`), while the DeepSeek Harness plugin uses
 * the host session id directly. The raw id is kept as a fallback so a future
 * agent with an unprefixed conversation id still resolves.
 */
export function taskRunConversationCandidates(
  agent: string | null | undefined,
  sessionId: string | null | undefined,
): string[] {
  const trimmed = sessionId?.trim();
  if (!trimmed) return [];
  const normalizedAgent = agent?.trim().toLowerCase() ?? '';
  const candidates: string[] = [];
  if (normalizedAgent === 'claude-code') candidates.push(`claude-code:${trimmed}`);
  else if (normalizedAgent === 'codex') candidates.push(`codex:${trimmed}`);
  else if (normalizedAgent === 'deepseek-harness') candidates.push(trimmed);
  else if (normalizedAgent) candidates.push(`${normalizedAgent}:${trimmed}`);
  candidates.push(trimmed);
  return [...new Set(candidates)];
}

/** Window wide enough to cover clock skew and delayed telemetry upload. */
export function taskRunConversationRange(
  run: Pick<AgentTaskRun, 'created_at' | 'started_at' | 'completed_at'>,
  now = Date.now(),
): string {
  const startedAt = run.started_at ?? run.created_at;
  const completedAt = run.completed_at ?? now;
  return encodeCustomTimeRange(
    Math.min(startedAt, completedAt) - RUN_CLOCK_PADDING_MS,
    Math.max(now, startedAt, completedAt) + RUN_CLOCK_PADDING_MS,
  );
}

/**
 * Resolve the observability conversation that holds a task run's agent
 * session. The session id is searched as a conversation-id substring inside
 * the run's time window, then matched against the agent's known id shapes.
 */
export async function resolveTaskRunConversationId(
  client: ApiClient,
  run: Pick<AgentTaskRun, 'agent' | 'created_at' | 'started_at' | 'completed_at'>,
  sessionId: string | null,
  now = Date.now(),
): Promise<string | null> {
  const candidates = taskRunConversationCandidates(run.agent, sessionId);
  if (candidates.length === 0) return null;
  const trimmed = sessionId?.trim();
  if (!trimmed) return null;
  const result = await listConversations(client, {
    limit: CONVERSATION_SEARCH_LIMIT,
    search: trimmed,
    range: taskRunConversationRange(run, now),
  });
  const ids = result.conversations
    .map((conversation) => conversation.conversationId)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
  for (const candidate of candidates) {
    if (ids.includes(candidate)) return candidate;
  }
  return (
    ids.find((id) => id === trimmed || id.endsWith(`:${trimmed}`) || id.endsWith(`-${trimmed}`)) ??
    null
  );
}
