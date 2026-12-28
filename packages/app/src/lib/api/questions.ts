import type {
  Question,
  QuestionAnswerItem,
  QuestionOrigin,
  QuestionStatus,
} from '@provon/questions/questions';
import type { ApiClient } from './client';

export function listProjectQuestions(
  client: ApiClient,
  options: {
    status?: QuestionStatus;
    origin?: QuestionOrigin;
    external_key?: string;
    limit?: number;
  } = {},
): Promise<{ questions: Question[] }> {
  return client.get<{ questions: Question[] }>('/questions', {
    ...(options.status ? { status: options.status } : {}),
    ...(options.origin ? { origin: options.origin } : {}),
    ...(options.external_key ? { external_key: options.external_key } : {}),
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
  });
}

export function answerProjectQuestion(
  client: ApiClient,
  questionId: string,
  answer: { text?: string; items?: QuestionAnswerItem[] },
): Promise<{ question: Question }> {
  return client.post<{ question: Question }>(
    `/questions/${encodeURIComponent(questionId)}/answer`,
    { answer },
  );
}
