import type { AgentTask, AgentTaskQuestion } from '@provon/tasks/tasks';

/**
 * Bridge between the task thread's question record and the project question
 * ledger. The question-answering capability supplies the implementation; the
 * task service only knows whether an answer arrived before a person was asked.
 */
export interface TaskQuestionResponder {
  /**
   * Record the agent's question and try to answer it from project evidence.
   * Returns the answer text and the identity that answered when Provon can
   * answer on the team's behalf; null leaves the task waiting on a person.
   */
  resolveTaskQuestion(input: {
    projectId: string;
    task: AgentTask;
    question: AgentTaskQuestion;
  }): Promise<{ answer: string; actor: { type: string; id: string } } | null>;

  /** Record a person's answer in the question ledger so it becomes durable memory. */
  recordHumanAnswer(input: {
    projectId: string;
    task: AgentTask;
    question: AgentTaskQuestion;
    answer: string;
    actor: { type: string; id: string };
  }): Promise<void>;
}
