import {
  MAX_QUESTION_ANSWER_TEXT_LENGTH,
  MAX_QUESTION_ESCALATION_DETAIL_LENGTH,
  MAX_QUESTION_ITEMS,
  MAX_QUESTION_OPTION_DESCRIPTION_LENGTH,
  MAX_QUESTION_OPTION_LABEL_LENGTH,
  MAX_QUESTION_OPTIONS,
  MAX_QUESTION_TEXT_LENGTH,
  boundQuestionText,
  type QuestionAnswer,
  type QuestionAnswerItem,
  type QuestionEscalationReason,
  type QuestionEvidence,
  type QuestionItem,
  type QuestionOption,
  type QuestionPrompt,
} from './questions.js';

/**
 * Pure question-answer resolution: prompt normalization, answer validation,
 * model-proposal parsing and the abstention policy that decides whether
 * Provon answers on the team's behalf or leaves the question open for a person.
 */

export interface QuestionAnswerProposal {
  answerable: boolean;
  confidence: number;
  answers: QuestionAnswerItem[];
  reason: string | null;
  escalation_reason: QuestionEscalationReason | null;
}

export interface QuestionAnswerPolicy {
  /** Minimum model confidence required to answer without a person. */
  min_confidence: number;
  /** Never answer from zero evidence, even when a model proposes one. */
  require_evidence: boolean;
}

export const DEFAULT_QUESTION_ANSWER_POLICY: QuestionAnswerPolicy = {
  min_confidence: 0.75,
  require_evidence: true,
};

export type QuestionResolutionDecision =
  | {
      outcome: 'answer';
      answer: QuestionAnswer;
      confidence: number;
      evidence: QuestionEvidence[];
    }
  | { outcome: 'escalate'; reason: QuestionEscalationReason; detail: string | null };

const PROPOSAL_ABSTENTION_REASONS = new Set<QuestionEscalationReason>([
  'insufficient_context',
  'conflicting_evidence',
  'out_of_scope',
  'low_confidence',
]);

const MAX_PROPOSAL_REASON_LENGTH = 400;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readTrimmedString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function parseOption(raw: unknown): QuestionOption | null {
  if (typeof raw === 'string') {
    const label = raw.trim();
    if (!label || label.length > MAX_QUESTION_OPTION_LABEL_LENGTH) return null;
    return { label };
  }
  if (!isRecord(raw)) return null;
  const label = readTrimmedString(raw.label);
  if (!label || label.length > MAX_QUESTION_OPTION_LABEL_LENGTH) return null;
  const description = readTrimmedString(raw.description);
  if (description && description.length > MAX_QUESTION_OPTION_DESCRIPTION_LENGTH) return null;
  return { label, ...(description ? { description } : {}) };
}

function parseItem(raw: unknown): QuestionItem | null {
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text || text.length > MAX_QUESTION_TEXT_LENGTH) return null;
    return { text, options: [], multi_select: false };
  }
  if (!isRecord(raw)) return null;
  const text = readTrimmedString(raw.question) ?? readTrimmedString(raw.text);
  if (!text || text.length > MAX_QUESTION_TEXT_LENGTH) return null;
  const header = readTrimmedString(raw.header);
  if (header && header.length > MAX_QUESTION_OPTION_LABEL_LENGTH) return null;

  const rawOptions = Array.isArray(raw.options) ? raw.options : [];
  if (rawOptions.length > MAX_QUESTION_OPTIONS) return null;
  const options: QuestionOption[] = [];
  const labels = new Set<string>();
  for (const entry of rawOptions) {
    const option = parseOption(entry);
    if (!option || labels.has(option.label)) return null;
    labels.add(option.label);
    options.push(option);
  }
  const multiSelect = raw.multiSelect === true || raw.multi_select === true || raw.multi === true;
  return {
    text,
    ...(header ? { header } : {}),
    options,
    multi_select: options.length > 0 ? multiSelect : false,
  };
}

/**
 * Normalize an untrusted ask payload into a QuestionPrompt.
 *
 * Accepts a plain string, a single `{ text }` question, a `{ question,
 * options?, multiSelect? }` item, or an array wrapper (`questions` / `items`)
 * shaped like Claude Code's AskUserQuestion and the equivalent host tools.
 * Returns null when any field violates a bound.
 */
export function parseQuestionPrompt(raw: unknown): QuestionPrompt | null {
  let list: unknown[];
  if (typeof raw === 'string') {
    list = [raw];
  } else if (Array.isArray(raw)) {
    list = raw;
  } else if (isRecord(raw)) {
    if (Array.isArray(raw.questions)) list = raw.questions;
    else if (Array.isArray(raw.items)) list = raw.items;
    else if (typeof raw.text === 'string') list = [raw];
    else if (typeof raw.question === 'string') list = [raw];
    else return null;
  } else {
    return null;
  }
  if (list.length === 0 || list.length > MAX_QUESTION_ITEMS) return null;

  // A wrapper `{ text }` or bare string list item is normalized by parseItem.
  const items: QuestionItem[] = [];
  for (const entry of list) {
    const item = parseItem(entry);
    if (!item) return null;
    items.push(item);
  }
  return { items };
}

/** Plain question text (all items, one per line) used for display and matching. */
export function renderQuestionPromptText(prompt: QuestionPrompt): string {
  return prompt.items.map((item) => item.text).join('\n');
}

/** Search query combining question text, headers and offered options. */
export function questionSearchQuery(prompt: QuestionPrompt): string {
  const parts: string[] = [];
  for (const item of prompt.items) {
    if (item.header) parts.push(item.header);
    parts.push(item.text);
    for (const option of item.options) {
      parts.push(option.label);
      if (option.description) parts.push(option.description);
    }
  }
  return parts.join(' ');
}

function formatAnswerItemValue(item: QuestionItem, answer: QuestionAnswerItem): string {
  const selected = answer.selected.join(', ');
  const text = answer.text?.trim() ?? '';
  if (selected && text) return `${selected} — ${text}`;
  return selected || text;
}

/** Render the answer delivered to the agent from its per-item answers. */
export function renderQuestionAnswerText(
  prompt: QuestionPrompt,
  items: readonly QuestionAnswerItem[],
): string {
  const byIndex = new Map(items.map((item) => [item.index, item]));
  if (prompt.items.length === 1) {
    const item = prompt.items[0]!;
    const answer = byIndex.get(0);
    if (!answer) return '';
    const value = formatAnswerItemValue(item, answer);
    return value.length > MAX_QUESTION_ANSWER_TEXT_LENGTH
      ? value.slice(0, MAX_QUESTION_ANSWER_TEXT_LENGTH)
      : value;
  }
  const lines: string[] = [];
  prompt.items.forEach((item, index) => {
    const answer = byIndex.get(index);
    if (!answer) return;
    const value = formatAnswerItemValue(item, answer);
    if (!value) return;
    const label = item.header ?? item.text;
    const clipped = label.length > 120 ? `${label.slice(0, 119)}…` : label;
    lines.push(`${clipped}: ${value}`);
  });
  const text = lines.join('\n');
  return text.length > MAX_QUESTION_ANSWER_TEXT_LENGTH
    ? text.slice(0, MAX_QUESTION_ANSWER_TEXT_LENGTH)
    : text;
}

/** Validate a structured answer against its prompt; returns an error message or null. */
export function validateQuestionAnswer(
  prompt: QuestionPrompt,
  answer: QuestionAnswer,
): string | null {
  if (!Array.isArray(answer.items)) return 'answers must be an array.';
  if (answer.items.length !== prompt.items.length) {
    return 'Every question must be answered exactly once.';
  }
  const seen = new Set<number>();
  for (const entry of answer.items) {
    if (!Number.isInteger(entry.index) || entry.index < 0 || entry.index >= prompt.items.length) {
      return 'Answer index is out of range.';
    }
    if (seen.has(entry.index)) return 'Answer index is repeated.';
    seen.add(entry.index);

    const item = prompt.items[entry.index]!;
    const selected = Array.isArray(entry.selected) ? entry.selected : [];
    const text = entry.text?.trim() ?? '';
    if (text.length > MAX_QUESTION_ANSWER_TEXT_LENGTH) {
      return 'Answer text is too long.';
    }
    const labels = new Set(item.options.map((option) => option.label));
    if (selected.some((label) => !labels.has(label))) {
      return `Answer selected an option that was not offered: "${selected.find((label) => !labels.has(label)) ?? ''}".`;
    }
    if (new Set(selected).size !== selected.length) {
      return 'Answer selected the same option twice.';
    }
    if (item.options.length === 0) {
      if (selected.length > 0) return 'A free-text question cannot select options.';
      if (!text) return 'A free-text question requires an answer.';
      continue;
    }
    if (!item.multi_select && selected.length > 1) {
      return 'This question accepts only one option.';
    }
    if (selected.length === 0 && !text) {
      return 'Choose an option or provide a custom answer.';
    }
  }
  return null;
}

export type HumanAnswerResult = { ok: true; answer: QuestionAnswer } | { ok: false; error: string };

/**
 * Build a validated answer from a person's plain text (single question) or
 * structured per-item answers (any prompt).
 */
export function buildHumanQuestionAnswer(
  prompt: QuestionPrompt,
  input: { text?: string | null; items?: readonly QuestionAnswerItem[] | null },
): HumanAnswerResult {
  if (Array.isArray(input.items)) {
    const items = input.items.map((item) => ({
      index: item.index,
      selected: Array.isArray(item.selected) ? [...item.selected] : [],
      text: readTrimmedString(item.text),
    }));
    const text = renderQuestionAnswerText(prompt, items);
    const answer: QuestionAnswer = { items, text };
    const error = validateQuestionAnswer(prompt, answer);
    if (error) return { ok: false, error };
    if (!text) return { ok: false, error: 'The answer is empty.' };
    return { ok: true, answer };
  }

  const text = readTrimmedString(input.text);
  if (!text) return { ok: false, error: 'An answer is required.' };
  if (text.length > MAX_QUESTION_ANSWER_TEXT_LENGTH) {
    return { ok: false, error: 'The answer is too long.' };
  }
  if (prompt.items.length !== 1) {
    return { ok: false, error: 'This question has multiple parts; answer each part.' };
  }
  const item = prompt.items[0]!;
  let answerItem: QuestionAnswerItem;
  if (item.options.length > 0) {
    const matched = item.options.find(
      (option) => option.label.toLowerCase() === text.toLowerCase(),
    );
    answerItem = matched
      ? { index: 0, selected: [matched.label], text: null }
      : { index: 0, selected: [], text };
  } else {
    answerItem = { index: 0, selected: [], text };
  }
  const answer: QuestionAnswer = {
    items: [answerItem],
    text: renderQuestionAnswerText(prompt, [answerItem]),
  };
  const error = validateQuestionAnswer(prompt, answer);
  if (error) return { ok: false, error };
  if (!answer.text) return { ok: false, error: 'The answer is empty.' };
  return { ok: true, answer };
}

function extractJsonObject(raw: string): unknown {
  let text = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fenced?.[1]) text = fenced[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * Parse an answer model's JSON proposal. Returns null when the payload is not
 * a usable proposal shape; semantic validity against the prompt is checked by
 * {@link decideQuestionResolution}.
 */
export function parseQuestionAnswerProposal(raw: string | object): QuestionAnswerProposal | null {
  const parsed = typeof raw === 'string' ? extractJsonObject(raw) : raw;
  if (!isRecord(parsed)) return null;
  if (typeof parsed.answerable !== 'boolean') return null;

  const answerable = parsed.answerable;
  const confidence =
    typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence)
      ? Math.min(1, Math.max(0, parsed.confidence))
      : answerable
        ? null
        : 0;
  if (confidence === null) return null;

  const rawAnswers = Array.isArray(parsed.answers) ? parsed.answers : answerable ? null : [];
  if (!rawAnswers) return null;
  const answers: QuestionAnswerItem[] = [];
  for (const entry of rawAnswers) {
    if (!isRecord(entry)) return null;
    if (typeof entry.index !== 'number' || !Number.isInteger(entry.index) || entry.index < 0) {
      return null;
    }
    const selected = Array.isArray(entry.selected)
      ? entry.selected
          .filter((label): label is string => typeof label === 'string')
          .map((label) => label.trim())
          .filter(Boolean)
      : [];
    const text = readTrimmedString(entry.text);
    if (text && text.length > MAX_QUESTION_ANSWER_TEXT_LENGTH) return null;
    answers.push({ index: entry.index, selected, text });
  }

  const reason = boundQuestionText(parsed.reason as string | null, MAX_PROPOSAL_REASON_LENGTH);
  const escalationReason =
    typeof parsed.escalation_reason === 'string' &&
    PROPOSAL_ABSTENTION_REASONS.has(parsed.escalation_reason as QuestionEscalationReason)
      ? (parsed.escalation_reason as QuestionEscalationReason)
      : null;

  return {
    answerable,
    confidence,
    answers,
    reason,
    escalation_reason: escalationReason,
  };
}

/** Turn a proposal into an answered decision, or abstain. */
export function decideQuestionResolution(input: {
  prompt: QuestionPrompt;
  evidence: readonly QuestionEvidence[];
  proposal: QuestionAnswerProposal;
  policy?: Partial<QuestionAnswerPolicy>;
}): QuestionResolutionDecision {
  const policy: QuestionAnswerPolicy = {
    ...DEFAULT_QUESTION_ANSWER_POLICY,
    ...(input.policy ?? {}),
  };
  const { prompt, evidence, proposal } = input;
  if (policy.require_evidence && evidence.length === 0) {
    return { outcome: 'escalate', reason: 'no_evidence', detail: null };
  }
  if (!proposal.answerable) {
    return {
      outcome: 'escalate',
      reason: proposal.escalation_reason ?? 'insufficient_context',
      detail: boundQuestionText(proposal.reason, MAX_QUESTION_ESCALATION_DETAIL_LENGTH),
    };
  }
  if (proposal.confidence < policy.min_confidence) {
    return {
      outcome: 'escalate',
      reason: 'low_confidence',
      detail: `Answer confidence ${proposal.confidence.toFixed(2)} is below the required ${policy.min_confidence.toFixed(2)}.`,
    };
  }
  const items = [...proposal.answers].sort((a, b) => a.index - b.index);
  const text = renderQuestionAnswerText(prompt, items);
  const answer: QuestionAnswer = { items, text };
  const error = validateQuestionAnswer(prompt, answer);
  if (error) {
    return {
      outcome: 'escalate',
      reason: 'invalid_answer',
      detail: boundQuestionText(error, MAX_QUESTION_ESCALATION_DETAIL_LENGTH),
    };
  }
  if (!text) {
    return {
      outcome: 'escalate',
      reason: 'invalid_answer',
      detail: 'The answer was empty.',
    };
  }
  return { outcome: 'answer', answer, confidence: proposal.confidence, evidence: [...evidence] };
}
