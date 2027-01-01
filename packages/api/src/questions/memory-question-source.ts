import {
  MEMORY_CONTENT_MAX_LENGTH,
  normalizeMemoryTopics,
  type MemoryRecord,
} from '@provon/memory';
import {
  MAX_QUESTION_EVIDENCE_EXCERPT_LENGTH,
  boundQuestionText,
  type Question,
  type QuestionAnswer,
  type QuestionEvidence,
} from '@provon/questions/questions';
import { renderQuestionPromptText } from '@provon/questions/resolution';
import type { MemoryService } from '../memory/memory-service.js';
import { tokenizeQueryTerms } from './query-terms.js';

/** How many project memories may back one answer. */
const MEMORY_EVIDENCE_LIMIT = 6;

/**
 * Memory side of question answering: active project memories matching the
 * question become answer evidence, and a person's answer is written back as a
 * durable, cited memory so the same question does not need a person twice.
 */
export interface QuestionMemorySource {
  recall(projectId: string, query: string): Promise<QuestionEvidence[]>;
  rememberAnswer(input: {
    projectId: string;
    question: Question;
    answer: QuestionAnswer;
    now: number;
  }): Promise<void>;
}

export function createQuestionMemorySource(
  memory: MemoryService,
  projectOrganizations: { resolveOrganizationId(projectId: string): Promise<string> },
): QuestionMemorySource {
  return {
    async recall(projectId, query) {
      const terms = tokenizeQueryTerms(query);
      if (terms.length === 0) return [];
      const orgId = await projectOrganizations.resolveOrganizationId(projectId);
      // Consumption view: organization-visible memories plus this project's isolated ones.
      const pool = await memory.list(orgId, { status: 'active', limit: 500, projectId });
      const selected = pool
        .map((record) => ({ record, score: memoryMatchScore(record, terms) }))
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score || b.record.updatedAt - a.record.updatedAt)
        .slice(0, MEMORY_EVIDENCE_LIMIT)
        .map((entry) => entry.record);
      return selected.map((record) => ({
        kind: 'memory' as const,
        ref: record.id,
        excerpt: boundQuestionText(record.content, MAX_QUESTION_EVIDENCE_EXCERPT_LENGTH) ?? '',
      }));
    },

    async rememberAnswer({ projectId, question, answer, now }) {
      const questionText = renderQuestionPromptText(question.prompt);
      const content = answerMemoryStatement(questionText, answer.text);
      if (!content) return;
      const orgId = await projectOrganizations.resolveOrganizationId(projectId);
      await memory.applyCandidates(
        orgId,
        [
          {
            now,
            candidate: {
              content,
              topics: normalizeMemoryTopics(['questions']),
              confidence: 1,
              citations: [
                {
                  conversationId: `question:${question.id}`,
                  evidenceRef: question.id,
                  excerpt: answer.text.slice(0, 200),
                },
              ],
            },
          },
        ],
        { visibility: 'project', projectId },
      );
    },
  };
}

function memoryMatchScore(record: MemoryRecord, terms: readonly string[]): number {
  const haystack = record.content.normalize('NFKC').toLowerCase();
  const extra = record.topics.join(' ').normalize('NFKC').toLowerCase();
  let score = 0;
  for (const term of terms) {
    if (haystack.includes(term)) score += 2;
    else if (extra.includes(term)) score += 1;
  }
  return score;
}

/** One-line durable statement built from a question and the person's answer. */
export function answerMemoryStatement(questionText: string, answerText: string): string {
  const question = boundQuestionText(questionText, 400) ?? '';
  const answer = boundQuestionText(answerText, 400) ?? '';
  if (!question || !answer) return '';
  const statement = `When asked "${question}", the team answered: ${answer}`;
  return statement.length > MEMORY_CONTENT_MAX_LENGTH
    ? statement.slice(0, MEMORY_CONTENT_MAX_LENGTH)
    : statement;
}
