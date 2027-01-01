import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import type { AgentTaskView } from '@provon/tasks/tasks';
import TaskHoverPreview from './TaskHoverPreview.svelte';

vi.mock('$app/navigation', () => ({ replaceState: vi.fn() }));

const queuedTask: AgentTaskView = {
  id: 'task',
  project_id: 'project',
  prompt: 'Review the release notes',
  stage: 'queued',
  source_folders: [],
  attachments: [],
  context_refs: [],
  queued_follow_ups: [],
  created_by_type: 'user',
  created_by_id: 'user',
  created_at: 0,
  updated_at: 60_000,
  accepted_at: null,
  accepted_by_type: null,
  accepted_by_id: null,
  latest_run: null,
  open_question: null,
  attention: null,
};

describe('task hover preview', () => {
  it('shows the project, task and update time before a runner is assigned', () => {
    const { body } = render(TaskHoverPreview, {
      props: { task: queuedTask, projectName: 'Release' },
    });
    expect(body).toContain(queuedTask.prompt);
    expect(body).toContain('Release');
    expect(body).toContain('Queued');
    expect(body).toContain(new Date(queuedTask.updated_at).toISOString());
    expect(body).not.toContain('<dl');
    expect(body).not.toContain('Computer');
  });

  it('shows the primary working folder and the question that is waiting for an answer', () => {
    const question = 'Should we keep the `/settings/profile` redirect?';
    const task: AgentTaskView = {
      ...queuedTask,
      stage: 'needs_input',
      source_folders: [
        { path: '/secondary', primary: false },
        { path: '/work/notes', primary: true },
      ],
      open_question: {
        id: 'question',
        task_id: queuedTask.id,
        run_id: null,
        text: question,
        status: 'open',
        asked_by_type: 'agent',
        asked_by_id: 'agent',
        asked_at: 0,
        answer: null,
        answer_attachments: [],
        answered_by_type: null,
        answered_by_id: null,
        answered_at: null,
      },
    };
    const { body } = render(TaskHoverPreview, { props: { task, projectName: 'Release' } });
    expect(body).toContain('/work/notes');
    expect(body).not.toContain('/secondary');
    expect(body).toContain('Needs answer');
    expect(body).toContain('Should we keep the ');
    expect(body).toMatch(/<code[^>]*>\/settings\/profile<\/code>/);
    expect(body).toContain(' redirect?');
  });
});
