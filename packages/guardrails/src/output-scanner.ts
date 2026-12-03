import { mapJsonStrings } from './json-strings.js';
import type { GuardrailOutputContent, GuardrailCheckRecord } from './types.js';
import { RedactionTokens } from './sensitive/redaction-tokens.js';
import { checkChunk as checkSensitiveChunk } from './sensitive/stream.js';
import { checkChunk as checkWordListChunk } from './rules/word-list/stream.js';
import { checkChunk as checkSystemPromptChunk } from './rules/system-prompt-leak/stream.js';
import { guardrailDescriptor, supportsGuardrailDirection } from './catalog.js';
import type {
  GuardrailRule,
  GuardrailConfig,
  GuardrailDecision,
  GuardrailLocation,
} from './types.js';
import type { SensitiveValueReplacer } from './sensitive/pseudonym.js';
import { configuredGuardrailAction } from './rule-params.js';
import type { GuardrailChunkInput, StreamGuardrailOutcome } from './stream-types.js';

const STREAM_CARRY_OVER_CHARS = 256;
const EMPTY_OUTCOME: StreamGuardrailOutcome = {
  decision: null,
  redactedChunkText: null,
  boundaryMatch: false,
};

/** Owns the carry window, ordered rewrites and abort boundary; rule modules own matching and redaction. */
export class OutputGuardrailScanner {
  private readonly carryByContent = new Map<string, { text: string; offset: number }>();
  private readonly distinctByPlugin = new Map<string, Set<string>>();
  constructor(
    private readonly config: GuardrailConfig | null | undefined,
    private readonly plugins: readonly GuardrailRule[],
    private readonly tokens: RedactionTokens = new RedactionTokens(),
    private readonly valueReplacer?: SensitiveValueReplacer,
    private readonly systemPrompt?: string,
    private readonly onCheck?: (record: GuardrailCheckRecord) => void,
    private readonly now: () => number = Date.now,
  ) {}

  /** Tool JSON is decoded a second time; it is not interchangeable with prose. */
  async evaluateContent(
    content: GuardrailOutputContent,
    key: string,
    update: 'append' | 'replace',
  ): Promise<StreamGuardrailOutcome> {
    if (content.kind !== 'tool_arguments')
      return this.evaluateChunk(content.text, content.location, key, update);
    let parsed: unknown;
    try {
      parsed = JSON.parse(content.text);
    } catch {
      // An incremental argument is not complete JSON. Escape-containing fragments
      // cannot be certified by a text scanner; require strict protection instead.
      if (content.text.includes('\\') && this.config?.mode === 'enforce') {
        const plugin = this.plugins.find(
          (rule) => configuredGuardrailAction(rule.config) !== 'audit',
        );
        if (plugin) {
          const decision: GuardrailDecision = {
            pluginId: plugin.id,
            action: 'block',
            direction: 'output',
            location: content.location,
            category: 'incomplete_tool_json',
            evidence: { 'provon.guard.buffer': 'incomplete_tool_json' },
          };
          this.onCheck?.({
            pluginId: plugin.id,
            direction: 'output',
            execution: 'immediate',
            status: 'checked',
            outcome: 'error',
            reason: 'incomplete_tool_json',
            startedAtMs: this.now(),
            durationMs: 0,
            action: 'block',
            location: content.location,
          });
          return { decision, decisions: [decision], redactedChunkText: null, boundaryMatch: false };
        }
      }
      return this.evaluateChunk(content.text, content.location, key, update);
    }
    const decisions: GuardrailDecision[] = [];
    const rewritten = await mapJsonStrings(
      parsed,
      content.location.path,
      async (text, location) => {
        const result = await this.evaluateChunk(
          text,
          location,
          `${key}:${location.path}`,
          'replace',
        );
        decisions.push(...(result.decisions ?? (result.decision ? [result.decision] : [])));
        return result.redactedChunkText ?? text;
      },
    );
    return {
      decision: decisions.find((item) => item.action === 'block') ?? decisions[0] ?? null,
      decisions,
      redactedChunkText:
        JSON.stringify(rewritten) === JSON.stringify(parsed) ? null : JSON.stringify(rewritten),
      boundaryMatch: false,
    };
  }

  async evaluateChunk(
    chunkText: string,
    location: GuardrailLocation = { path: '' },
    key = '',
    update: 'append' | 'replace' = 'append',
  ): Promise<StreamGuardrailOutcome> {
    if (!chunkText || !this.config || this.config.mode === 'off') return EMPTY_OUTCOME;
    if (!this.carryByContent.has(key) && this.carryByContent.size >= 128)
      throw new Error('response_content_limit');
    const previous =
      update === 'replace'
        ? { text: '', offset: 0 }
        : (this.carryByContent.get(key) ?? { text: '', offset: 0 });
    const carryLength = previous.text.length;
    const window = previous.text + chunkText;
    this.carryByContent.set(key, {
      text: window.slice(-STREAM_CARRY_OVER_CHARS),
      offset: previous.offset + chunkText.length,
    });
    const decisions: GuardrailDecision[] = [];
    let rewritten = chunkText;
    let boundaryMatch = false;
    for (const plugin of this.plugins) {
      if (!supportsGuardrailDirection(plugin, 'output')) continue;
      const distinct = this.distinctByPlugin.get(plugin.id) ?? new Set<string>();
      this.distinctByPlugin.set(plugin.id, distinct);
      const input: GuardrailChunkInput = {
        config: this.config,
        plugin,
        window: window.slice(0, carryLength) + rewritten,
        chunkText: rewritten,
        carryLength,
        distinct,
        tokens: this.tokens,
        valueReplacer: this.valueReplacer,
        systemPrompt: this.systemPrompt,
      };
      const startedAtMs = this.now();
      const outcome = await checkChunk(input);
      if (outcome?.decision) {
        outcome.decision = {
          ...outcome.decision,
          location: {
            ...location,
            ...(outcome.decision.location
              ? {
                  start: previous.offset - carryLength + (outcome.decision.location.start ?? 0),
                  end: previous.offset - carryLength + (outcome.decision.location.end ?? 0),
                }
              : {}),
          },
        };
        decisions.push(outcome.decision);
      }
      const missingPrompt = plugin.id === 'provon.guard.system-prompt-leak' && !this.systemPrompt;
      this.onCheck?.({
        pluginId: plugin.id,
        direction: 'output',
        execution: 'immediate',
        status: missingPrompt ? 'not_evaluated' : 'checked',
        outcome: missingPrompt
          ? null
          : outcome?.decision || outcome?.redactedChunkText
            ? 'match'
            : 'pass',
        reason: missingPrompt ? 'missing_system_prompt' : undefined,
        startedAtMs,
        durationMs: Math.max(0, this.now() - startedAtMs),
        action: outcome?.decision?.action,
        wouldAction: outcome?.decision?.wouldAction,
        location: outcome?.decision?.location ?? location,
      });
      if (!outcome) continue;
      if (
        outcome.decision?.action === 'block' ||
        (outcome.decision?.action === 'transform' && outcome.boundaryMatch)
      )
        return { ...outcome, decisions };
      if (
        outcome.redactedChunkText &&
        this.config.mode === 'enforce' &&
        configuredGuardrailAction(plugin.config) === 'transform'
      )
        rewritten = outcome.redactedChunkText;
      boundaryMatch ||= outcome.boundaryMatch;
    }
    return {
      decision:
        decisions.find((decision) => decision.action === 'transform') ?? decisions[0] ?? null,
      decisions,
      redactedChunkText: rewritten === chunkText ? null : rewritten,
      boundaryMatch,
    };
  }
}

async function checkChunk(input: GuardrailChunkInput): Promise<StreamGuardrailOutcome | null> {
  const descriptor = guardrailDescriptor(input.plugin.id);
  if (descriptor?.contentKind) return checkSensitiveChunk(input, descriptor.contentKind);
  if (descriptor?.rule === 'word_list') return checkWordListChunk(input);
  if (descriptor?.rule === 'system_prompt_leakage') return checkSystemPromptChunk(input);
  return null;
}
