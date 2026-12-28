import { tokenizeQueryTerms } from './query-terms.js';
import {
  buildHumanQuestionAnswer,
  decideQuestionResolution,
  parseQuestionAnswerProposal,
  questionSearchQuery,
  renderQuestionPromptText,
  type QuestionAnswerPolicy,
  type QuestionResolutionDecision,
} from '@provon/questions/resolution';
import {
  MAX_QUESTION_EVIDENCE_ITEMS,
  MAX_QUESTION_EVIDENCE_EXCERPT_LENGTH,
  boundQuestionText,
  createQuestion,
  type Question,
  type QuestionAnswerItem,
  type QuestionEvidence,
  type QuestionListFilter,
  type QuestionOrigin,
  type QuestionOriginRef,
  type QuestionPrompt,
  type QuestionStore,
} from '@provon/questions/questions';
import { createQuestionId } from '@provon/questions/question-ids';
import type { QuestionMemorySource } from './memory-question-source.js';
import type { QuestionModel } from './question-model.js';

/** Identity recorded on answers Provon gave on the team's behalf. */
export const PROVON_QUESTION_ANSWERER = { type: 'provon', id: 'questions' } as const;

/** Hook hosts give PreToolUse ~8s; keep the answer model well inside that budget. */
export const QUESTION_MODEL_TIMEOUT_MS = 4_000;
const PRECEDENT_SCAN_LIMIT = 100;
const PRECEDENT_EVIDENCE_LIMIT = 3;
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;

/** Domain error mapped by the route module onto a JSON error response. */
export class QuestionError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'QuestionError';
  }
}

export interface QuestionActor {
  type: string;
  id: string;
}

export interface AskQuestionCommand {
  projectId: string;
  origin: QuestionOrigin;
  originRef: QuestionOriginRef;
  externalKey: string | null;
  prompt: QuestionPrompt;
  context: string | null;
  askedByType: string;
  askedById: string;
}

export interface AskQuestionResult {
  question: Question;
  outcome: 'answered' | 'open';
}

export interface HumanAnswerInput {
  text?: string | null;
  items?: readonly QuestionAnswerItem[] | null;
}

export interface AnswerQuestionByHumanCommand {
  projectId: string;
  questionId: string;
  actor: QuestionActor;
  answer: HumanAnswerInput;
  now?: number;
}

export interface AnswerCapturedQuestionCommand {
  projectId: string;
  externalKey: string;
  /** Required only when no question was recorded for the key yet. */
  prompt: QuestionPrompt | null;
  context: string | null;
  origin: QuestionOrigin;
  originRef: QuestionOriginRef;
  actor: QuestionActor;
  answer: HumanAnswerInput;
  now?: number;
}

export interface QuestionServiceOptions {
  store: QuestionStore;
  memory?: QuestionMemorySource;
  model?: QuestionModel;
  now?: () => number;
  newQuestionId?: () => string;
  policy?: Partial<QuestionAnswerPolicy>;
  modelTimeoutMs?: number;
  /**
   * Called after a person's answer is recorded (including overrides of an
   * automatic answer). Used to mirror the correction into the surface that
   * originally asked, such as a task question row.
   */
  onHumanAnswer?: (question: Question) => Promise<void>;
}

/**
 * Question answering use case: records what an agent asked, gathers project
 * evidence (memories and earlier human answers), asks the answer model through
 * Auto Router for a bounded proposal, and either answers on the team's behalf
 * or leaves the question open for a person. Human answers are written back as
 * cited memories; automatic answers never become memories.
 */
export class QuestionService {
  private readonly store: QuestionStore;
  private readonly memory?: QuestionMemorySource;
  private readonly model?: QuestionModel;
  private readonly now: () => number;
  private readonly newQuestionId: () => string;
  private readonly policy: Partial<QuestionAnswerPolicy>;
  private readonly modelTimeoutMs: number;
  private readonly onHumanAnswer?: (question: Question) => Promise<void>;

  constructor(options: QuestionServiceOptions) {
    this.store = options.store;
    this.memory = options.memory;
    this.model = options.model;
    this.now = options.now ?? Date.now;
    this.newQuestionId = options.newQuestionId ?? (() => createQuestionId());
    this.policy = options.policy ?? {};
    this.modelTimeoutMs = options.modelTimeoutMs ?? QUESTION_MODEL_TIMEOUT_MS;
    this.onHumanAnswer = options.onHumanAnswer;
  }

  async ask(command: AskQuestionCommand): Promise<AskQuestionResult> {
    if (command.externalKey) {
      const existing = await this.store.getQuestionByExternalKey(
        command.projectId,
        command.externalKey,
      );
      if (existing) {
        return {
          question: existing,
          outcome: existing.status === 'answered' ? 'answered' : 'open',
        };
      }
    }

    const now = this.now();
    const evidence = await this.collectEvidence(command.projectId, command.prompt, command.context);
    const decision = await this.resolveAnswer(
      command.projectId,
      command.prompt,
      command.context,
      evidence,
    );
    const escalation =
      decision.outcome === 'escalate'
        ? { reason: decision.reason, detail: decision.detail }
        : { reason: null, detail: null };

    const question = createQuestion({
      id: this.newQuestionId(),
      projectId: command.projectId,
      origin: command.origin,
      originRef: command.originRef,
      externalKey: command.externalKey,
      prompt: command.prompt,
      context: command.context,
      askedByType: command.askedByType,
      askedById: command.askedById,
      askedAt: now,
      escalationReason: escalation.reason,
      escalationDetail: escalation.detail,
    });
    const inserted = await this.store.insertQuestion(question);
    if (inserted.id !== question.id) {
      // A concurrent retry with the same external key won the insert; return
      // its record instead of answering a second time.
      return {
        question: inserted,
        outcome: inserted.status === 'answered' ? 'answered' : 'open',
      };
    }
    if (decision.outcome !== 'answer') {
      return { question: inserted, outcome: 'open' };
    }
    const answered = await this.store.recordAnswer({
      projectId: command.projectId,
      questionId: inserted.id,
      answer: decision.answer,
      mode: 'auto',
      evidence: decision.evidence,
      confidence: decision.confidence,
      answeredByType: PROVON_QUESTION_ANSWERER.type,
      answeredById: PROVON_QUESTION_ANSWERER.id,
      now,
    });
    if (!answered) return { question: inserted, outcome: 'open' };
    return { question: answered, outcome: 'answered' };
  }

  list(projectId: string, filter: QuestionListFilter = {}): Promise<Question[]> {
    const limit = Math.min(Math.max(filter.limit ?? DEFAULT_LIST_LIMIT, 1), MAX_LIST_LIMIT);
    return this.store.listQuestions(projectId, { ...filter, limit });
  }

  async get(projectId: string, questionId: string): Promise<Question> {
    const question = await this.store.getQuestion(projectId, questionId);
    if (!question) throw new QuestionError(404, 'QUESTION_NOT_FOUND', 'Question not found.');
    return question;
  }

  /** A person answers (or overrides the automatic answer to) a question. */
  async answerByHuman(command: AnswerQuestionByHumanCommand): Promise<Question> {
    const now = command.now ?? this.now();
    const question = await this.store.getQuestion(command.projectId, command.questionId);
    if (!question) throw new QuestionError(404, 'QUESTION_NOT_FOUND', 'Question not found.');
    if (question.status === 'withdrawn') {
      throw new QuestionError(409, 'QUESTION_WITHDRAWN', 'This question was withdrawn.');
    }
    const built = buildHumanQuestionAnswer(question.prompt, command.answer);
    if (!built.ok) throw new QuestionError(400, 'INVALID_QUESTION_ANSWER', built.error);
    const updated = await this.store.recordAnswer({
      projectId: command.projectId,
      questionId: question.id,
      answer: built.answer,
      mode: 'human',
      evidence: [],
      confidence: null,
      answeredByType: command.actor.type,
      answeredById: command.actor.id,
      now,
    });
    if (!updated) {
      throw new QuestionError(409, 'QUESTION_WITHDRAWN', 'This question was withdrawn.');
    }
    await this.rememberHumanAnswer(command.projectId, updated, now);
    await this.notifyHumanAnswer(updated);
    return updated;
  }

  /**
   * Record a person's answer addressed by the ask's idempotency key (host
   * PostToolUse capture and task-thread answers). Creates the question when no
   * ask record exists yet.
   */
  async answerCaptured(command: AnswerCapturedQuestionCommand): Promise<Question> {
    const now = command.now ?? this.now();
    let question = await this.store.getQuestionByExternalKey(
      command.projectId,
      command.externalKey,
    );
    if (!question) {
      if (!command.prompt) {
        throw new QuestionError(404, 'QUESTION_NOT_FOUND', 'Question not found.');
      }
      question = await this.store.insertQuestion(
        createQuestion({
          id: this.newQuestionId(),
          projectId: command.projectId,
          origin: command.origin,
          originRef: command.originRef,
          externalKey: command.externalKey,
          prompt: command.prompt,
          context: command.context,
          askedByType: command.actor.type,
          askedById: command.actor.id,
          askedAt: now,
          escalationReason: 'insufficient_context',
          escalationDetail: null,
        }),
      );
    }
    return this.answerByHuman({
      projectId: command.projectId,
      questionId: question.id,
      actor: command.actor,
      answer: command.answer,
      now,
    });
  }

  async withdraw(projectId: string, questionId: string): Promise<Question> {
    const withdrawn = await this.store.withdrawQuestion(projectId, questionId, this.now());
    if (!withdrawn) throw new QuestionError(404, 'QUESTION_NOT_FOUND', 'Question not found.');
    return withdrawn;
  }

  private async collectEvidence(
    projectId: string,
    prompt: QuestionPrompt,
    context: string | null,
  ): Promise<QuestionEvidence[]> {
    const query = `${questionSearchQuery(prompt)} ${context ?? ''}`.trim();
    const evidence: QuestionEvidence[] = [];

    if (this.memory) {
      try {
        evidence.push(...(await this.memory.recall(projectId, query)));
      } catch (error) {
        console.error('[questions] memory recall failed', error);
      }
    }

    try {
      const answered = await this.store.listQuestions(projectId, {
        status: 'answered',
        limit: PRECEDENT_SCAN_LIMIT,
      });
      // Only answered questions give precedent evidence: automatic answers are
      // not allowed to reinforce themselves into future answers.
      const humanAnswers = answered.filter(
        (entry) => entry.answer_mode === 'human' && entry.answer !== null,
      );
      for (const entry of rankPrecedents(humanAnswers, query).slice(0, PRECEDENT_EVIDENCE_LIMIT)) {
        evidence.push(precedentEvidence(entry));
      }
    } catch (error) {
      console.error('[questions] precedent lookup failed', error);
    }

    return evidence.slice(0, MAX_QUESTION_EVIDENCE_ITEMS);
  }

  private async resolveAnswer(
    projectId: string,
    prompt: QuestionPrompt,
    context: string | null,
    evidence: readonly QuestionEvidence[],
  ): Promise<QuestionResolutionDecision> {
    if (evidence.length === 0) {
      return { outcome: 'escalate', reason: 'no_evidence', detail: null };
    }
    if (!this.model) {
      return {
        outcome: 'escalate',
        reason: 'model_unavailable',
        detail: 'No answer model is available.',
      };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.modelTimeoutMs);
    let raw: string;
    try {
      raw = await this.model.propose({
        projectId,
        prompt,
        context,
        evidence,
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        return {
          outcome: 'escalate',
          reason: 'timeout',
          detail: 'The answer model did not respond in time.',
        };
      }
      return {
        outcome: 'escalate',
        reason: 'model_unavailable',
        detail: errorMessage(error).slice(0, 300),
      };
    } finally {
      clearTimeout(timer);
    }
    const proposal = parseQuestionAnswerProposal(raw);
    if (!proposal) {
      return {
        outcome: 'escalate',
        reason: 'invalid_answer',
        detail: 'The answer model returned an unreadable proposal.',
      };
    }
    return decideQuestionResolution({
      prompt,
      evidence,
      proposal,
      policy: this.policy,
    });
  }

  private async rememberHumanAnswer(
    projectId: string,
    question: Question,
    now: number,
  ): Promise<void> {
    if (!this.memory || !question.answer) return;
    try {
      await this.memory.rememberAnswer({
        projectId,
        question,
        answer: question.answer,
        now,
      });
    } catch (error) {
      console.error('[questions] memory write-back failed', error);
    }
  }

  private async notifyHumanAnswer(question: Question): Promise<void> {
    if (!this.onHumanAnswer) return;
    try {
      await this.onHumanAnswer(question);
    } catch (error) {
      console.error('[questions] human answer listener failed', error);
    }
  }
}

function precedentEvidence(question: Question): QuestionEvidence {
  const asked = boundQuestionText(renderQuestionPromptText(question.prompt), 260) ?? '';
  const answered = boundQuestionText(question.answer?.text ?? '', 300) ?? '';
  const excerpt = boundQuestionText(
    `Asked: ${asked}\nAnswered: ${answered}`,
    MAX_QUESTION_EVIDENCE_EXCERPT_LENGTH,
  );
  return {
    kind: 'precedent',
    ref: question.id,
    excerpt: excerpt ?? '',
    label: 'human_answer',
  };
}

function rankPrecedents(entries: readonly Question[], query: string): Question[] {
  const queryTerms = new Set(tokenizeQueryTerms(query));
  if (queryTerms.size === 0) return [];
  const scored: { entry: Question; score: number }[] = [];
  for (const entry of entries) {
    const text = `${renderQuestionPromptText(entry.prompt)} ${entry.answer?.text ?? ''}`;
    const terms = new Set(tokenizeQueryTerms(text));
    let overlap = 0;
    for (const term of queryTerms) {
      if (terms.has(term)) overlap += 1;
    }
    if (overlap === 0) continue;
    scored.push({ entry, score: overlap / queryTerms.size });
  }
  scored.sort((left, right) => right.score - left.score);
  return scored.map((item) => item.entry);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
