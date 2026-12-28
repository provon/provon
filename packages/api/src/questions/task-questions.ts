import { parseQuestionPrompt } from '@provon/questions/resolution';
import {
  taskQuestionExternalKey,
  type QuestionOriginRef,
  type QuestionPrompt,
} from '@provon/questions/questions';
import type { AgentTask, AgentTaskQuestion } from '@provon/tasks/tasks';
import type { TaskQuestionResponder } from '../tasks/question-responder.js';
import { PROVON_QUESTION_ANSWERER, type QuestionService } from './question-service.js';

function taskQuestionOriginRef(task: AgentTask, question: AgentTaskQuestion): QuestionOriginRef {
  return {
    task_id: task.id,
    task_question_id: question.id,
    ...(question.run_id ? { run_id: question.run_id } : {}),
  };
}

function taskQuestionPrompt(question: AgentTaskQuestion): QuestionPrompt | null {
  return parseQuestionPrompt({ text: question.text });
}

/**
 * Task-run questions are free-text asks written to the runner's question file.
 * They enter the same question ledger as structured host asks so the answer
 * basis, overrides and memory write-back stay in one place.
 */
export function createTaskQuestionResponder(service: QuestionService): TaskQuestionResponder {
  return {
    async resolveTaskQuestion({ projectId, task, question }) {
      const prompt = taskQuestionPrompt(question);
      if (!prompt) return null;
      const result = await service.ask({
        projectId,
        origin: 'task',
        originRef: taskQuestionOriginRef(task, question),
        externalKey: taskQuestionExternalKey(question.id),
        prompt,
        context: task.prompt,
        askedByType: question.asked_by_type,
        askedById: question.asked_by_id,
      });
      const answer = result.question.answer?.text.trim();
      if (result.outcome !== 'answered' || !answer) return null;
      return { answer, actor: { ...PROVON_QUESTION_ANSWERER } };
    },

    async recordHumanAnswer({ projectId, task, question, answer, actor }) {
      await service.answerCaptured({
        projectId,
        externalKey: taskQuestionExternalKey(question.id),
        prompt: taskQuestionPrompt(question),
        context: task.prompt,
        origin: 'task',
        originRef: taskQuestionOriginRef(task, question),
        actor,
        answer: { text: answer },
      });
    },
  };
}
