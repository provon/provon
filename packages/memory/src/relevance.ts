import { SCREENING_EVIDENCE_MAX_CHARS } from './memory-rule.js';

/**
 * Cheap pre-extraction relevance decision. A screening model judges whether a
 * settled conversation contains anything durable matching the configured
 * focus points. Irrelevant conversations skip the more expensive extractor.
 * This module is pure: prompt construction and tolerant output parsing.
 *
 * The screen is deliberately a binary gate. The extractor receives the full
 * focus-point list itself, so the screen never needs to report which points
 * matched.
 */

export interface RelevanceDecision {
  relevant: boolean;
}

export interface RelevancePrompt {
  system: string;
  user: (evidence: string) => string;
}

export function buildRelevancePrompt(focusPoints: readonly string[]): RelevancePrompt {
  const numbered = focusPoints.map((focus, index) => `${index + 1}. ${focus}`).join('\n');
  const system = [
    'You are a relevance filter for a memory system that remembers durable project facts.',
    'Decide whether the conversation contains information worth remembering against the listed focus points.',
    'Treat small talk, greetings, one-off questions, transient status, and purely procedural noise as irrelevant.',
    'A conversation is relevant only when it reveals a durable convention, preference, decision, environment fact, or reusable workflow matching a focus point.',
    'Return ONLY a JSON object of the form {"relevant": true} or {"relevant": false}. Do not explain your answer.',
  ].join('\n');
  const user = (evidence: string) =>
    `Focus points:\n${numbered}\n\nConversation excerpt:\n${evidence}`;
  return { system, user };
}

/** Trim evidence for the cheap screening call. */
export function renderScreeningEvidence(evidenceText: string): string {
  return evidenceText.slice(0, SCREENING_EVIDENCE_MAX_CHARS);
}

/**
 * Parse the screening model output tolerantly. Returns null when the output
 * cannot be interpreted; callers fail open to extraction in that case.
 */
export function parseRelevanceDecision(raw: unknown): RelevanceDecision | null {
  const payload = readJsonObject(raw);
  if (!payload) return null;
  const relevant = payload['relevant'];
  if (typeof relevant === 'boolean') return { relevant };
  if (typeof relevant === 'string') {
    const normalized = relevant.trim().toLowerCase();
    if (normalized === 'true') return { relevant: true };
    if (normalized === 'false') return { relevant: false };
  }
  return null;
}

function readJsonObject(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced?.[1] ?? trimmed).trim();
  try {
    const parsed: unknown = JSON.parse(body);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start === -1 || end <= start) return null;
    try {
      const parsed: unknown = JSON.parse(body.slice(start, end + 1));
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
}
