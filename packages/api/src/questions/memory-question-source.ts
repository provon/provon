import {
  MEMORY_CONTENT_MAX_LENGTH,
  MEMORY_TITLE_MAX_LENGTH,
  normalizeMemoryTopics,
  type MemoryKind,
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

export function createQuestionMemorySource(memory: MemoryService): QuestionMemorySource {
  return {
    async recall(projectId, query) {
      const terms = tokenizeQueryTerms(query);
      if (terms.length === 0) return [];
      const pool = await memory.list(projectId, { status: 'active', limit: 500 });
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
        label: record.kind,
      }));
    },

    async rememberAnswer({ projectId, question, answer, now }) {
      const questionText = renderQuestionPromptText(question.prompt);
      const content = answerMemoryStatement(questionText, answer.text);
      if (!content) return;
      await memory.applyCandidates(projectId, [
        {
          now,
          candidate: {
            kind: inferQuestionAnswerMemoryKind(questionText, answer.text),
            content,
            title: boundQuestionText(questionText, MEMORY_TITLE_MAX_LENGTH) ?? 'Team answer',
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
      ]);
    },
  };
}

function memoryMatchScore(record: MemoryRecord, terms: readonly string[]): number {
  const haystack = record.content.normalize('NFKC').toLowerCase();
  const extra = `${record.title ?? ''} ${record.topics.join(' ')}`.normalize('NFKC').toLowerCase();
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

/**
 * Deterministic memory-kind classification for a human answer. Mirrors the
 * closed memory vocabulary; defaults to a project convention.
 */
export function inferQuestionAnswerMemoryKind(
  questionText: string,
  answerText: string,
): MemoryKind {
  const text = `${questionText} ${answerText}`.toLowerCase();
  if (/\b(prefer|preference|prefers|rather|favorite|favourite)\b/.test(text)) {
    return 'user_preference';
  }
  if (
    /\b(architecture|architectural|design|pattern|framework|library|database|orm|stack|approach|structure|trade-?off)\b/.test(
      text,
    )
  ) {
    return 'architecture_decision';
  }
  if (
    /\b(run|command|install|build|test|lint|format|deploy|script|workflow|pipeline|step|release)\b/.test(
      text,
    )
  ) {
    return 'workflow';
  }
  if (
    /\b(version|port|path|directory|folder|env|environment variable|node|python|os|machine|host|url|endpoint|sdk)\b/.test(
      text,
    )
  ) {
    return 'environment_fact';
  }
  return 'project_convention';
}
