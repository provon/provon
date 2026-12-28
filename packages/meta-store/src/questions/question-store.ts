import { and, desc, eq, ne } from 'drizzle-orm';
import {
  applyQuestionAnswered,
  applyQuestionWithdrawn,
  type Question,
  type QuestionListFilter,
  type QuestionStore,
  type RecordQuestionAnswerInput,
} from '@provon/questions/questions';
import { createQuestionAnswerId } from '@provon/questions/question-ids';
import type { QuestionsDb } from '../db/scopes.js';
import { questionAnswers, questions } from '../schema/questions.js';

type QuestionRow = typeof questions.$inferSelect;

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;

/**
 * Drizzle-backed implementation of the questions store.
 *
 * Question rows carry the current answer for fast reads; every recorded answer
 * also lands in `question_answers`, where a later human override marks the
 * previous row superseded instead of erasing the audit trail.
 */
export class DrizzleQuestionStore implements QuestionStore {
  constructor(private readonly db: QuestionsDb) {}

  async insertQuestion(question: Question): Promise<Question> {
    const inserted = await this.db
      .insert(questions)
      .values({
        projectId: question.project_id,
        id: question.id,
        origin: question.origin,
        originRef: question.origin_ref,
        externalKey: question.external_key,
        prompt: question.prompt,
        status: question.status,
        context: question.context,
        askedByType: question.asked_by_type,
        askedById: question.asked_by_id,
        askedAt: question.asked_at,
        answer: question.answer,
        answerMode: question.answer_mode,
        answerEvidence: question.answer_evidence,
        answerConfidence: question.answer_confidence,
        answeredByType: question.answered_by_type,
        answeredById: question.answered_by_id,
        answeredAt: question.answered_at,
        escalationReason: question.escalation_reason,
        escalationDetail: question.escalation_detail,
        updatedAt: question.updated_at,
      })
      .onConflictDoNothing()
      .returning();
    if (inserted[0]) return questionFromRow(inserted[0]);
    if (question.external_key) {
      const existing = await this.getQuestionByExternalKey(
        question.project_id,
        question.external_key,
      );
      if (existing) return existing;
    }
    throw new Error('Question insert conflicted without an existing external-key row.');
  }

  async getQuestion(projectId: string, questionId: string): Promise<Question | null> {
    const row = await this.db
      .select()
      .from(questions)
      .where(and(eq(questions.projectId, projectId), eq(questions.id, questionId)))
      .get();
    return row ? questionFromRow(row) : null;
  }

  async getQuestionByExternalKey(projectId: string, externalKey: string): Promise<Question | null> {
    const row = await this.db
      .select()
      .from(questions)
      .where(and(eq(questions.projectId, projectId), eq(questions.externalKey, externalKey)))
      .get();
    return row ? questionFromRow(row) : null;
  }

  async listQuestions(projectId: string, filter: QuestionListFilter = {}): Promise<Question[]> {
    const limit = Math.min(Math.max(filter.limit ?? DEFAULT_LIST_LIMIT, 1), MAX_LIST_LIMIT);
    const conditions = [eq(questions.projectId, projectId)];
    if (filter.status) conditions.push(eq(questions.status, filter.status));
    if (filter.origin) conditions.push(eq(questions.origin, filter.origin));
    if (filter.externalKey) conditions.push(eq(questions.externalKey, filter.externalKey));
    const rows = await this.db
      .select()
      .from(questions)
      .where(and(...conditions))
      .orderBy(desc(questions.askedAt), desc(questions.id))
      .limit(limit)
      .all();
    return rows.map(questionFromRow);
  }

  async recordAnswer(input: RecordQuestionAnswerInput): Promise<Question | null> {
    const existing = await this.getQuestion(input.projectId, input.questionId);
    if (!existing || existing.status === 'withdrawn') return null;
    const next = applyQuestionAnswered(existing, input);
    const updated = await this.db
      .update(questions)
      .set({
        status: next.status,
        answer: next.answer,
        answerMode: next.answer_mode,
        answerEvidence: next.answer_evidence,
        answerConfidence: next.answer_confidence,
        answeredByType: next.answered_by_type,
        answeredById: next.answered_by_id,
        answeredAt: next.answered_at,
        escalationReason: next.escalation_reason,
        escalationDetail: next.escalation_detail,
        updatedAt: next.updated_at,
      })
      .where(
        and(
          eq(questions.projectId, input.projectId),
          eq(questions.id, input.questionId),
          ne(questions.status, 'withdrawn'),
        ),
      )
      .returning();
    if (!updated[0]) return null;

    await this.db
      .update(questionAnswers)
      .set({ superseded: true })
      .where(
        and(
          eq(questionAnswers.projectId, input.projectId),
          eq(questionAnswers.questionId, input.questionId),
          eq(questionAnswers.superseded, false),
        ),
      );
    await this.db.insert(questionAnswers).values({
      projectId: input.projectId,
      id: createQuestionAnswerId(),
      questionId: input.questionId,
      answer: input.answer,
      mode: input.mode,
      evidence: [...input.evidence],
      confidence: input.confidence,
      answeredByType: input.answeredByType,
      answeredById: input.answeredById,
      answeredAt: input.now,
      superseded: false,
    });
    return questionFromRow(updated[0]);
  }

  async withdrawQuestion(
    projectId: string,
    questionId: string,
    now: number,
  ): Promise<Question | null> {
    const existing = await this.getQuestion(projectId, questionId);
    if (!existing) return null;
    if (existing.status === 'withdrawn') return existing;
    const next = applyQuestionWithdrawn(existing, now);
    const updated = await this.db
      .update(questions)
      .set({ status: next.status, updatedAt: next.updated_at })
      .where(
        and(
          eq(questions.projectId, projectId),
          eq(questions.id, questionId),
          ne(questions.status, 'withdrawn'),
        ),
      )
      .returning();
    return updated[0] ? questionFromRow(updated[0]) : this.getQuestion(projectId, questionId);
  }
}

function questionFromRow(row: QuestionRow): Question {
  return {
    id: row.id,
    project_id: row.projectId,
    origin: row.origin,
    origin_ref: row.originRef,
    external_key: row.externalKey,
    prompt: row.prompt,
    status: row.status,
    context: row.context,
    asked_by_type: row.askedByType,
    asked_by_id: row.askedById,
    asked_at: row.askedAt,
    answer: row.answer,
    answer_mode: row.answerMode,
    answer_evidence: row.answerEvidence,
    answer_confidence: row.answerConfidence,
    answered_by_type: row.answeredByType,
    answered_by_id: row.answeredById,
    answered_at: row.answeredAt,
    escalation_reason: row.escalationReason,
    escalation_detail: row.escalationDetail,
    updated_at: row.updatedAt,
  };
}
