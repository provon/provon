/**
 * Normalized keyword haystack for one conversation trajectory.
 *
 * Rule keyword pre-filtering is the cheapest decision in the diagnostics
 * pipeline and must stay that way: building the haystack walks every event and
 * serializes its content blocks, messages and tool payloads, so it is built
 * once per trajectory and reused by every rule rather than rebuilt per rule.
 */
import type { ConversationTrajectoryEvidence } from '@provon/observability/conversation/trajectory';

export interface TrajectoryKeywordIndex {
  matches(keywords: readonly string[]): boolean;
}

export function buildTrajectoryKeywordIndex(
  trajectory: ConversationTrajectoryEvidence,
): TrajectoryKeywordIndex {
  let haystack: string | null = null;
  return {
    matches(keywords) {
      if (keywords.length === 0) return true;
      haystack ??= keywordHaystack(trajectory);
      return keywords.some((keyword) => haystack!.includes(normalizeKeyword(keyword)));
    },
  };
}

function normalizeKeyword(keyword: string): string {
  return keyword.normalize('NFKC').trim().toLocaleLowerCase();
}

function keywordHaystack(trajectory: ConversationTrajectoryEvidence): string {
  const parts: string[] = [];
  appendText(parts, trajectory.goal?.text);
  appendText(parts, trajectory.terminal.finalAnswer?.text);
  for (const event of trajectory.events) {
    appendText(parts, event.title);
    appendText(parts, event.content.text);
    appendText(parts, event.genAi.errorType);
    appendText(parts, event.genAi.retrieval.queryText);
    appendText(parts, event.genAi.tool.name);
    appendJson(parts, event.content.blocks);
    appendJson(parts, event.genAi.content.inputMessages);
    appendJson(parts, event.genAi.content.outputMessages);
    appendJson(parts, event.genAi.tool.callArguments);
    appendJson(parts, event.genAi.tool.callResult);
  }
  return parts.join('\n').normalize('NFKC').toLocaleLowerCase();
}

function appendText(parts: string[], value: string | null | undefined): void {
  if (typeof value === 'string' && value.length > 0) parts.push(value);
}

function appendJson(parts: string[], value: unknown): void {
  if (value === null || value === undefined) return;
  try {
    appendText(parts, JSON.stringify(value));
  } catch {
    // Unserializable payloads contribute no searchable text.
  }
}
