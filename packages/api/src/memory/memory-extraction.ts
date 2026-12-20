import {
  candidateIsGrounded,
  parseMemoryExtraction,
  buildRelevancePrompt,
  parseRelevanceDecision,
  renderScreeningEvidence,
  MEMORY_KINDS,
  RECOMMENDED_MEMORY_CONFIDENCE,
  DEFAULT_MAX_MEMORIES_PER_RUN,
  SCREENING_MAX_TOKENS,
  resolveMemoryRuleConfiguration,
  type MemoryExtractionCandidate,
} from '@provon/memory';
import type { OTelSpan } from '@provon/telemetry-schema';
import { canonicalToMemoryRule } from '@provon/memory/projection';
import type { RuleStore } from '@provon/rules';
import { MEMORY_OWNER } from '@provon/memory/projection';
import type { ConversationTrajectoryEvidence } from '@provon/observability/conversation/trajectory';
import type { MemoryService } from './memory-service.js';

/**
 * Memory extraction use-case. A single focus-point policy drives two model
 * stages: a cheap relevance screen that drops irrelevant conversations, then
 * the grounded extractor. Model and evidence are ports so orchestration is
 * unit-testable with fakes and stays free of HTTP/SQL concerns.
 */

/** Trace the model calls should join; the parent is the memory extraction span. */
export interface MemoryModelTraceContext {
  traceId: string;
  parentSpanId: string;
}

export interface MemoryExtractionModel {
  extract(input: {
    projectId: string;
    modelRef: string | null;
    system: string;
    prompt: string;
    trace?: MemoryModelTraceContext;
    /** Receives the gateway GenAI spans (model/tokens/cost) collected for this call. */
    onTraceSpans?: (spans: readonly OTelSpan[]) => void;
  }): Promise<string>;
  /** Cheap relevance screening call (small output budget). */
  screen(input: {
    projectId: string;
    modelRef: string | null;
    system: string;
    prompt: string;
    maxTokens?: number;
    trace?: MemoryModelTraceContext;
    onTraceSpans?: (spans: readonly OTelSpan[]) => void;
  }): Promise<string>;
}

export interface MemoryEvidenceReader {
  read(projectId: string, conversationId: string): Promise<ConversationTrajectoryEvidence | null>;
}

export const MEMORY_EVIDENCE_MAX_CHARS = 60_000;

export interface MemoryConversationResult {
  conversationId: string;
  focusPoints: number;
  /** Configured screening model ref (null = project default decision model). */
  screeningModel: string | null;
  /** Configured extraction model ref (null = project default decision model). */
  extractionModel: string | null;
  screened: boolean;
  relevant: boolean;
  candidates: number;
  published: number;
  created: number;
  updated: number;
  skipped: string[];
  /** Gateway GenAI spans (model/tokens/cost) collected for the screen/extract calls. */
  modelSpans: OTelSpan[];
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
    options: { trace?: MemoryModelTraceContext } = {},
  ): Promise<MemoryConversationResult> {
    const now = this.opts.now?.() ?? Date.now();
    const modelSpans: OTelSpan[] = [];
    const collectSpans = (spans: readonly OTelSpan[]): void => {
      modelSpans.push(...spans);
    };
    const result: MemoryConversationResult = {
      conversationId,
      focusPoints: 0,
      screeningModel: null,
      extractionModel: null,
      screened: false,
      relevant: true,
      candidates: 0,
      published: 0,
      created: 0,
      updated: 0,
      skipped: [],
      modelSpans,
    };

    const stored = await this.opts.ruleStore.listRules(projectId, {
      owner: MEMORY_OWNER,
      enabled: true,
    });
    const policyEntry = stored.find((entry) => entry.rule.key === 'memory');
    if (!policyEntry) return result;

    const rule = canonicalToMemoryRule(policyEntry.rule);
    const config = resolveMemoryRuleConfiguration(rule.configuration);
    const focusPoints = config.focusPoints;
    result.focusPoints = focusPoints.length;
    result.screeningModel = config.screeningModel;
    result.extractionModel = config.extractionModel;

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

    if (!this.opts.model) {
      result.skipped.push('model_not_configured');
      return result;
    }

    // Stage 1: cheap relevance screening. Any failure is fail-open: a broken
    // filter must not silently suppress memory extraction.
    const screening = buildRelevancePrompt(focusPoints);
    try {
      const raw = await this.opts.model.screen({
        projectId,
        modelRef: config.screeningModel,
        system: screening.system,
        prompt: screening.user(renderScreeningEvidence(evidenceText)),
        maxTokens: SCREENING_MAX_TOKENS,
        ...(options.trace ? { trace: options.trace } : {}),
        onTraceSpans: collectSpans,
      });
      const decision = parseRelevanceDecision(raw);
      if (decision) {
        result.screened = true;
        result.relevant = decision.relevant;
      } else {
        result.skipped.push('filter_parse_error');
      }
    } catch {
      result.skipped.push('filter_error');
    }

    if (result.screened && !result.relevant) {
      result.skipped.push('filtered_irrelevant');
      return result;
    }

    // Stage 2: grounded extraction guided by the full focus-point list.
    const prompt = buildExtractionPrompt(focusPoints);
    let raw: string;
    try {
      raw = await this.opts.model.extract({
        projectId,
        modelRef: config.extractionModel,
        system: prompt.system,
        prompt: prompt.user(evidenceText),
        ...(options.trace ? { trace: options.trace } : {}),
        onTraceSpans: collectSpans,
      });
    } catch {
      result.skipped.push('model_error:memory');
      return result;
    }

    const parsed = parseMemoryExtraction(raw, {
      conversationId,
      allowedKinds: [...MEMORY_KINDS],
      maxCandidates: DEFAULT_MAX_MEMORIES_PER_RUN,
    });
    const evidenceEventIds = new Set(
      evidence.events.map((event) => event.id).filter((id): id is string => Boolean(id)),
    );
    const grounded = parsed.accepted
      .filter((candidate) => candidate.confidence >= RECOMMENDED_MEMORY_CONFIDENCE)
      .filter((candidate) => candidateIsGrounded(candidate, evidenceText, evidenceEventIds))
      .slice(0, DEFAULT_MAX_MEMORIES_PER_RUN);
    result.candidates += grounded.length;

    if (grounded.length === 0) return result;
    const applied = await this.opts.memoryService.applyCandidates(
      projectId,
      grounded.map((candidate) => ({
        ruleId: policyEntry.rule.id,
        candidate,
        now,
      })),
    );
    result.created += applied.created;
    result.updated += applied.updated;
    result.published += applied.created + applied.updated;
    return result;
  }
}

export function buildExtractionPrompt(focusPoints: readonly string[]): {
  system: string;
  user: (evidence: string) => string;
} {
  const focusList = focusPoints.map((focus, index) => `${index + 1}. ${focus}`).join('\n');
  const system = [
    'You extract durable, reusable memories from a coding-agent conversation.',
    'Only state facts explicitly supported by the conversation. Never infer secrets, credentials, or one-off transient details.',
    'Each memory must be a self-contained statement an agent can act on in a future session.',
    'Classify each memory with exactly one kind: user_preference, project_convention, architecture_decision, environment_fact, or workflow.',
    'Return ONLY a JSON object of the form',
    '{"memories":[{"kind":"<kind>","title":"<short title or null>","content":"<one concise statement>","topics":["..."],"confidence":0.0,"citations":[{"evidenceRef":"<event id or null>","excerpt":"<verbatim supporting excerpt>"}]}]}',
    'Citations must include a verbatim excerpt from the evidence. If you cannot quote one, set evidenceRef to the bracketed event id shown before the line. If nothing durable is present, return {"memories":[]}.',
  ].join('\n');
  const user = (evidence: string) =>
    `Focus points (remember what matches these):\n${focusList}\n\nConversation evidence:\n${evidence}`;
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
