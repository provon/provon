/**
 * Agent Questions domain model.
 *
 * A coding agent asks its team a question — a structured ask-user tool call
 * with options, or a free-text question from a task run. Provon answers on the
 * team's behalf when project evidence settles the question, records the basis,
 * and leaves the question open only when the context is genuinely missing.
 *
 * This module owns the question/answer shapes, the pure transitions and the
 * persistence port. Evidence retrieval, model invocation and learning live in
 * `@provon/api`; persistence lives in `@provon/meta-store`.
 */

export const QUESTION_STATUSES = ['open', 'answered', 'withdrawn'] as const;
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];

export const QUESTION_ORIGINS = ['task', 'ask_tool', 'api'] as const;
export type QuestionOrigin = (typeof QUESTION_ORIGINS)[number];

/** `auto`: Provon answered from project evidence; `human`: a person answered. */
export const QUESTION_ANSWER_MODES = ['auto', 'human'] as const;
export type QuestionAnswerMode = (typeof QUESTION_ANSWER_MODES)[number];

export const QUESTION_EVIDENCE_KINDS = ['rule', 'memory', 'precedent', 'repo_fact'] as const;
export type QuestionEvidenceKind = (typeof QUESTION_EVIDENCE_KINDS)[number];

/**
 * Why Provon did not answer on the team's behalf. `invalid_answer`,
 * `model_unavailable` and `timeout` are technical abstentions; the rest are
 * genuine gaps in the project's context.
 */
export const QUESTION_ESCALATION_REASONS = [
  'no_evidence',
  'insufficient_context',
  'conflicting_evidence',
  'out_of_scope',
  'low_confidence',
  'invalid_answer',
  'model_unavailable',
  'timeout',
] as const;
export type QuestionEscalationReason = (typeof QUESTION_ESCALATION_REASONS)[number];

export const MAX_QUESTION_TEXT_LENGTH = 4_000;
export const MAX_QUESTION_OPTION_LABEL_LENGTH = 200;
export const MAX_QUESTION_OPTION_DESCRIPTION_LENGTH = 400;
export const MAX_QUESTION_ITEMS = 8;
export const MAX_QUESTION_OPTIONS = 16;
export const MAX_QUESTION_CONTEXT_LENGTH = 4_000;
export const MAX_QUESTION_ANSWER_TEXT_LENGTH = 4_000;
export const MAX_QUESTION_EVIDENCE_EXCERPT_LENGTH = 600;
export const MAX_QUESTION_EVIDENCE_ITEMS = 8;
export const MAX_QUESTION_ESCALATION_DETAIL_LENGTH = 400;

/** One selectable answer offered by the asker. */
export interface QuestionOption {
  label: string;
  description?: string;
}

/** One question inside an ask. A free-text question has no options. */
export interface QuestionItem {
  text: string;
  header?: string;
  options: QuestionOption[];
  multi_select: boolean;
}

/** Normalized prompt carried by a Question. */
export interface QuestionPrompt {
  items: QuestionItem[];
}

/** The answer to one item of the prompt. */
export interface QuestionAnswerItem {
  /** Index into `QuestionPrompt.items`. */
  index: number;
  /** Chosen option labels, in the order the asker offered them. */
  selected: string[];
  /** Free-text answer, or extra clarification beside a selection. */
  text: string | null;
}

export interface QuestionAnswer {
  items: QuestionAnswerItem[];
  /** Rendered answer text delivered to the agent and shown in the Workbench. */
  text: string;
}

/** One piece of project evidence that supports (or was considered for) an answer. */
export interface QuestionEvidence {
  kind: QuestionEvidenceKind;
  /** Id of the memory/rule/question that backs the answer, when one exists. */
  ref: string | null;
  /** Bounded excerpt shown to the answer model and the Workbench. */
  excerpt: string;
  /** Source vocabulary, for example a rule key or answer origin. */
  label?: string;
  confidence?: number;
}

/** Where the question came from, in enough detail to link it back. */
export interface QuestionOriginRef {
  task_id?: string;
  task_question_id?: string;
  run_id?: string;
  session_id?: string;
  tool_use_id?: string;
  conversation_id?: string;
  cwd?: string;
  agent?: string;
}

export interface Question {
  id: string;
  project_id: string;
  origin: QuestionOrigin;
  origin_ref: QuestionOriginRef;
  /**
   * Idempotency key for asks that may be retried by hosts: `task:<questionId>`
   * or `ask:<source>:<sessionId>:<toolUseId>`. Null when the caller does not
   * provide one.
   */
  external_key: string | null;
  prompt: QuestionPrompt;
  status: QuestionStatus;
  /** What the asker is working on (task prompt, working directory); bounded. */
  context: string | null;
  asked_by_type: string;
  asked_by_id: string;
  asked_at: number;
  answer: QuestionAnswer | null;
  answer_mode: QuestionAnswerMode | null;
  answer_evidence: QuestionEvidence[];
  answer_confidence: number | null;
  answered_by_type: string | null;
  answered_by_id: string | null;
  answered_at: number | null;
  /** Present while the question is open: why a person is needed. */
  escalation_reason: QuestionEscalationReason | null;
  escalation_detail: string | null;
  updated_at: number;
}

export interface QuestionListFilter {
  status?: QuestionStatus;
  origin?: QuestionOrigin;
  /** Exact idempotency-key lookup (for example a task question's ledger row). */
  externalKey?: string;
  limit?: number;
}

export interface CreateQuestionInput {
  id: string;
  projectId: string;
  origin: QuestionOrigin;
  originRef: QuestionOriginRef;
  externalKey: string | null;
  prompt: QuestionPrompt;
  context: string | null;
  askedByType: string;
  askedById: string;
  askedAt: number;
  escalationReason: QuestionEscalationReason | null;
  escalationDetail: string | null;
}

export interface ApplyQuestionAnswerInput {
  answer: QuestionAnswer;
  mode: QuestionAnswerMode;
  evidence: readonly QuestionEvidence[];
  confidence: number | null;
  answeredByType: string;
  answeredById: string;
  now: number;
}

export interface RecordQuestionAnswerInput extends ApplyQuestionAnswerInput {
  projectId: string;
  questionId: string;
}

/**
 * Persistence port for project questions. Implemented by `@provon/meta-store`;
 * consumed by the API service and tests.
 */
export interface QuestionStore {
  /**
   * Insert an open question. When another row already owns the same project and
   * `external_key`, return that existing row instead of failing, so a retried
   * ask stays idempotent under concurrent requests.
   */
  insertQuestion(question: Question): Promise<Question>;
  getQuestion(projectId: string, questionId: string): Promise<Question | null>;
  getQuestionByExternalKey(projectId: string, externalKey: string): Promise<Question | null>;
  listQuestions(projectId: string, filter?: QuestionListFilter): Promise<Question[]>;
  /**
   * Record an answer (auto or human). Any previous answer on the question is
   * kept in history as superseded. Returns null when the question is missing
   * or withdrawn.
   */
  recordAnswer(input: RecordQuestionAnswerInput): Promise<Question | null>;
  withdrawQuestion(projectId: string, questionId: string, now: number): Promise<Question | null>;
}

export function isQuestionStatus(value: unknown): value is QuestionStatus {
  return typeof value === 'string' && (QUESTION_STATUSES as readonly string[]).includes(value);
}

export function isQuestionOrigin(value: unknown): value is QuestionOrigin {
  return typeof value === 'string' && (QUESTION_ORIGINS as readonly string[]).includes(value);
}

/** Bound a string for storage/display; returns null when blank. */
export function boundQuestionText(value: string | null | undefined, limit: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > limit ? trimmed.slice(0, limit) : trimmed;
}

/** Idempotency key for a task-run question (task question id is minted by tasks). */
export function taskQuestionExternalKey(taskQuestionId: string): string {
  return `task:${taskQuestionId}`;
}

/**
 * Idempotency key for a host ask-user tool call. The hook payload carries the
 * same session id and tool-use id on PreToolUse and PostToolUse, so both sides
 * address one question record without local state.
 */
export function askToolExternalKey(input: {
  source: string;
  sessionId: string | null;
  toolUseId: string | null;
}): string | null {
  const source = input.source.trim().toLowerCase();
  const sessionId = input.sessionId?.trim();
  const toolUseId = input.toolUseId?.trim();
  if (!source || !sessionId || !toolUseId) return null;
  return `ask:${source}:${sessionId}:${toolUseId}`;
}

/** Create an open question row with its escalation state. */
export function createQuestion(input: CreateQuestionInput): Question {
  const askedAt = input.askedAt;
  return {
    id: input.id,
    project_id: input.projectId,
    origin: input.origin,
    origin_ref: input.originRef,
    external_key: input.externalKey,
    prompt: input.prompt,
    status: 'open',
    context: boundQuestionText(input.context, MAX_QUESTION_CONTEXT_LENGTH),
    asked_by_type: input.askedByType,
    asked_by_id: input.askedById,
    asked_at: askedAt,
    answer: null,
    answer_mode: null,
    answer_evidence: [],
    answer_confidence: null,
    answered_by_type: null,
    answered_by_id: null,
    answered_at: null,
    escalation_reason: input.escalationReason,
    escalation_detail: boundQuestionText(
      input.escalationDetail,
      MAX_QUESTION_ESCALATION_DETAIL_LENGTH,
    ),
    updated_at: askedAt,
  };
}

/** Move a question to answered; any escalation state is cleared. */
export function applyQuestionAnswered(
  question: Question,
  input: ApplyQuestionAnswerInput,
): Question {
  return {
    ...question,
    status: 'answered',
    answer: input.answer,
    answer_mode: input.mode,
    answer_evidence: input.evidence.slice(0, MAX_QUESTION_EVIDENCE_ITEMS),
    answer_confidence: input.confidence,
    answered_by_type: input.answeredByType,
    answered_by_id: input.answeredById,
    answered_at: input.now,
    escalation_reason: null,
    escalation_detail: null,
    updated_at: input.now,
  };
}

export function applyQuestionWithdrawn(question: Question, now: number): Question {
  if (question.status === 'withdrawn') return question;
  return {
    ...question,
    status: 'withdrawn',
    updated_at: now,
  };
}
