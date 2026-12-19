import {
  candidateIsGrounded,
  parseMemoryExtraction,
  type MemoryExtractionCandidate,
  type MemoryRule,
} from '@provon/memory';
import { canonicalToMemoryRule } from '@provon/memory/projection';
import type { RuleStore } from '@provon/rules';
import { MEMORY_OWNER } from '@provon/memory/projection';
import type { ConversationTrajectoryEvidence } from '@provon/observability/conversation/trajectory';
import type { MemoryService } from './memory-service.js';

/**
 * Memory extraction use-case. It reads settled conversation evidence, applies
 * each enabled memory rule's selector/policy, calls an injected model port,
 * validates and grounds candidates, and persists them through MemoryService.
 *
 * The model and evidence reader are ports so the orchestration is unit-testable
 * with fakes and stays free of HTTP/SQL concerns.
 */

export interface MemoryExtractionModel {
  extract(input: {
    projectId: string;
    modelRef: string | null;
    system: string;
    prompt: string;
  }): Promise<string>;
}

export interface MemoryEvidenceReader {
  read(projectId: string, conversationId: string): Promise<ConversationTrajectoryEvidence | null>;
}

export const MEMORY_EVIDENCE_MAX_CHARS = 60_000;

export interface MemoryConversationResult {
  conversationId: string;
  rulesConsidered: number;
  rulesRun: number;
  candidates: number;
  published: number;
  created: number;
  updated: number;
  skipped: string[];
}

export interface MemoryExtractionExecutorOptions {
  ruleStore: RuleStore;
  memoryService: MemoryService;
  evidence: MemoryEvidenceReader;
  model: MemoryExtractionModel | null;
  now?: () => number;
}

export class MemoryExtractionExecutor {
  constructor(private readonly opts: MemoryExtractionExecutorOptions) {}

  async extractConversation(
    projectId: string,
    conversationId: string,
  ): Promise<MemoryConversationResult> {
    const now = this.opts.now?.() ?? Date.now();
    const result: MemoryConversationResult = {
      conversationId,
      rulesConsidered: 0,
      rulesRun: 0,
      candidates: 0,
      published: 0,
      created: 0,
      updated: 0,
      skipped: [],
    };

    const stored = await this.opts.ruleStore.listRules(projectId, {
      owner: MEMORY_OWNER,
      enabled: true,
    });
    const rules: Array<{ id: string; rule: MemoryRule }> = stored.map((entry) => ({
      id: entry.rule.id,
      rule: canonicalToMemoryRule(entry.rule),
    }));
    result.rulesConsidered = rules.length;
    if (rules.length === 0) return result;

    const evidence = await this.opts.evidence.read(projectId, conversationId);
    if (!evidence) {
      result.skipped.push('evidence_missing');
      return result;
    }
    const evidenceText = renderTrajectoryText(evidence, MEMORY_EVIDENCE_MAX_CHARS);
    if (evidenceText.trim().length < 24) {
      result.skipped.push('evidence_too_short');
      return result;
    }
    const evidenceEventIds = new Set(
      evidence.events.map((event) => event.id).filter((id): id is string => Boolean(id)),
    );

    if (!this.opts.model) {
      result.skipped.push('model_not_configured');
      return result;
    }

    for (const { id: ruleId, rule } of rules) {
      const config = rule.configuration;
      if (!keywordGate(config.keywords, evidenceText)) {
        result.skipped.push(`keyword_mismatch:${rule.key}`);
        continue;
      }
      result.rulesRun += 1;
      const prompt = buildExtractionPrompt(rule);
      let raw: string;
      try {
        raw = await this.opts.model.extract({
          projectId,
          modelRef: config.extractionModel,
          system: prompt.system,
          prompt: prompt.user(evidenceText),
        });
      } catch {
        result.skipped.push(`model_error:${rule.key}`);
        continue;
      }

      const parsed = parseMemoryExtraction(raw, {
        conversationId,
        allowedKinds: config.kinds,
        maxCandidates: config.maxMemoriesPerRun,
      });
      const grounded = parsed.accepted
        .filter((candidate) => candidate.confidence >= config.minConfidence)
        .filter((candidate) => candidateIsGrounded(candidate, evidenceText, evidenceEventIds))
        .slice(0, config.maxMemoriesPerRun);
      result.candidates += grounded.length;

      if (grounded.length === 0) continue;
      const applied = await this.opts.memoryService.applyCandidates(
        projectId,
        grounded.map((candidate) => ({
          ruleId,
          candidate,
          ttlDays: config.ttlDays,
          now,
        })),
      );
      result.created += applied.created;
      result.updated += applied.updated;
      result.published += applied.created + applied.updated;
    }

    return result;
  }
}

export function keywordGate(keywords: readonly string[], text: string): boolean {
  if (keywords.length === 0) return true;
  const haystack = text.toLowerCase();
  return keywords.some((keyword) => haystack.includes(keyword.toLowerCase()));
}

export function buildExtractionPrompt(rule: MemoryRule): {
  system: string;
  user: (evidence: string) => string;
} {
  const config = rule.configuration;
  const focus = config.focus.length > 0 ? config.focus.join('; ') : rule.description;
  const system = [
    'You extract durable, reusable memories from a coding-agent conversation.',
    'Only state facts explicitly supported by the conversation. Never infer secrets, credentials, or one-off transient details.',
    'Each memory must be a self-contained statement an agent can act on in a future session.',
    'Return ONLY a JSON object of the form',
    '{"memories":[{"kind":"<kind>","title":"<short title or null>","content":"<one concise statement>","topics":["..."],"confidence":0.0,"citations":[{"evidenceRef":"<event id or null>","excerpt":"<verbatim supporting excerpt>"}]}]}',
    `Allowed kinds: ${config.kinds.join(', ')}.`,
    'Citations must include a verbatim excerpt from the evidence. If you cannot quote one, set evidenceRef to the bracketed event id shown before the line. If nothing durable is present, return {"memories":[]}.',
  ].join('\n');
  const user = (evidence: string) =>
    `Memory family: ${rule.name}\nWhat to remember: ${focus}\n\nConversation evidence:\n${evidence}`;
  return { system, user };
}

/** Bounded deterministic text rendering of trajectory events for the model. */
export function renderTrajectoryText(
  evidence: ConversationTrajectoryEvidence,
  maxChars: number,
): string {
  const lines: string[] = [];
  let length = 0;
  for (const event of evidence.events) {
    const text = event.content?.text?.trim();
    if (!text) continue;
    const role = event.content?.role ?? 'event';
    // Surface the stable event id so evidenceRef citations can be verified.
    const idPrefix = event.id ? `[${event.id}] ` : '';
    const line = `${idPrefix}${role}: ${text}`;
    if (length + line.length + 1 > maxChars) break;
    lines.push(line);
    length += line.length + 1;
  }
  return lines.join('\n');
}

export type { MemoryExtractionCandidate };
