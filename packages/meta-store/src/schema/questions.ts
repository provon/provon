import {
  foreignKey,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import type {
  QuestionAnswer,
  QuestionAnswerMode,
  QuestionEscalationReason,
  QuestionEvidence,
  QuestionOrigin,
  QuestionOriginRef,
  QuestionPrompt,
  QuestionStatus,
} from '@provon/questions/questions';
import { projects } from './tenancy.js';

export const questions = sqliteTable(
  'questions',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    id: text('id').notNull(),
    origin: text('origin').$type<QuestionOrigin>().notNull(),
    originRef: text('origin_ref', { mode: 'json' })
      .$type<QuestionOriginRef>()
      .notNull()
      .default({}),
    externalKey: text('external_key'),
    prompt: text('prompt', { mode: 'json' }).$type<QuestionPrompt>().notNull(),
    status: text('status').$type<QuestionStatus>().notNull(),
    context: text('context'),
    askedByType: text('asked_by_type').notNull(),
    askedById: text('asked_by_id').notNull(),
    askedAt: integer('asked_at').notNull(),
    answer: text('answer', { mode: 'json' }).$type<QuestionAnswer>(),
    answerMode: text('answer_mode').$type<QuestionAnswerMode>(),
    answerEvidence: text('answer_evidence', { mode: 'json' })
      .$type<QuestionEvidence[]>()
      .notNull()
      .default([]),
    answerConfidence: real('answer_confidence'),
    answeredByType: text('answered_by_type'),
    answeredById: text('answered_by_id'),
    answeredAt: integer('answered_at'),
    escalationReason: text('escalation_reason').$type<QuestionEscalationReason>(),
    escalationDetail: text('escalation_detail'),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    externalKeyUnique: uniqueIndex('idx_questions_project_external_key').on(
      table.projectId,
      table.externalKey,
    ),
    projectStatusIdx: index('idx_questions_project_status_updated').on(
      table.projectId,
      table.status,
      table.updatedAt,
    ),
    projectAskedIdx: index('idx_questions_project_asked').on(table.projectId, table.askedAt),
  }),
);

export const questionAnswers = sqliteTable(
  'question_answers',
  {
    projectId: text('project_id').notNull(),
    id: text('id').notNull(),
    questionId: text('question_id').notNull(),
    answer: text('answer', { mode: 'json' }).$type<QuestionAnswer>().notNull(),
    mode: text('mode').$type<QuestionAnswerMode>().notNull(),
    evidence: text('evidence', { mode: 'json' }).$type<QuestionEvidence[]>().notNull().default([]),
    confidence: real('confidence'),
    answeredByType: text('answered_by_type').notNull(),
    answeredById: text('answered_by_id').notNull(),
    answeredAt: integer('answered_at').notNull(),
    superseded: integer('superseded', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    questionFk: foreignKey({
      columns: [table.projectId, table.questionId],
      foreignColumns: [questions.projectId, questions.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    questionIdx: index('idx_question_answers_project_question').on(
      table.projectId,
      table.questionId,
      table.answeredAt,
    ),
  }),
);
