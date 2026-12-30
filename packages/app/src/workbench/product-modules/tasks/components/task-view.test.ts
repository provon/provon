import { describe, expect, it } from 'vitest';
import {
  AGENT_TASK_STAGES,
  AGENT_TASK_STATUS_GROUPS,
  type TaskRunnerView,
} from '@provon/tasks/tasks';
import {
  AGENT_TASK_STAGE_LABELS,
  AGENT_TASK_STATUS_LABELS,
  agentTaskFailureLabel,
  agentTaskModelLabel,
  agentTaskRunStatusTone,
  agentTaskStageTone,
  agentTaskStatusLabel,
  filterAgentTasksByStatusGroup,
  formatCacheHitPercent,
  formatCompactTokens,
  formatExactTokens,
  formatMessageClock,
  formatRunDuration,
  formatTaskListAge,
  formatTaskListTime,
  formatTaskTimestamp,
  formatUsageLabel,
  isAgentTaskCanceling,
  isClosedAgentTaskStage,
  isTerminalAgentTaskRunStatus,
  promptExcerpt,
} from './task-view';

function runner(overrides: Partial<TaskRunnerView> = {}): TaskRunnerView {
  return {
    id: 'atrt_1',
    project_id: 'proj_1',
    device_id: 'dev_1',
    device_name: 'Studio Mac',
    agent: 'claude-code',
    agent_version: '1.0.0',
    status: 'online',
    capabilities: {
      models: [{ id: 'sonnet', label: 'Sonnet', reasoning_efforts: [] }],
    },
    max_concurrent_tasks: 1,
    wake_seq: 0,
    last_seen_at: 1,
    created_at: 1,
    updated_at: 1,
    online: true,
    ...overrides,
  };
}

describe('agent task view model', () => {
  it('maps stages and run statuses to tones and terminal states', () => {
    expect(agentTaskStageTone('planned')).toBe('secondary');
    expect(agentTaskStageTone('waiting')).toBe('secondary');
    expect(agentTaskStageTone('working')).toBe('info');
    expect(agentTaskStageTone('needs_input')).toBe('destructive');
    expect(agentTaskStageTone('review')).toBe('warning');
    expect(agentTaskStageTone('accepted')).toBe('success');
    expect(agentTaskStageTone('canceled')).toBe('secondary');
    expect(isClosedAgentTaskStage('accepted')).toBe(true);
    expect(isClosedAgentTaskStage('canceled')).toBe(true);
    expect(isClosedAgentTaskStage('review')).toBe(false);

    expect(agentTaskRunStatusTone('queued')).toBe('warning');
    expect(agentTaskRunStatusTone('running')).toBe('info');
    expect(agentTaskRunStatusTone('completed')).toBe('success');
    expect(agentTaskRunStatusTone('failed')).toBe('destructive');
    expect(agentTaskRunStatusTone('cancelled')).toBe('secondary');
    expect(isTerminalAgentTaskRunStatus('completed')).toBe(true);
    expect(isTerminalAgentTaskRunStatus('running')).toBe(false);
  });

  it('labels every task stage with its coarse status', () => {
    for (const stage of AGENT_TASK_STAGES) {
      expect(AGENT_TASK_STAGE_LABELS[stage]).toBeTruthy();
    }
    for (const group of AGENT_TASK_STATUS_GROUPS) {
      expect(AGENT_TASK_STATUS_LABELS[group]).toBeTruthy();
    }
    expect(agentTaskStatusLabel('planned')).toBe('Queued');
    expect(agentTaskStatusLabel('waiting')).toBe('Queued');
    expect(agentTaskStatusLabel('working')).toBe('In progress');
    expect(agentTaskStatusLabel('needs_input')).toBe('Needs input');
    expect(agentTaskStatusLabel('review')).toBe('In review');
    expect(agentTaskStatusLabel('accepted')).toBe('Accepted');
    expect(agentTaskStatusLabel('canceled')).toBe('Canceled');
  });

  it('filters sidebar tasks by coarse status group', () => {
    const tasks = [
      { id: 'planned', stage: 'planned' as const },
      { id: 'working', stage: 'working' as const },
      { id: 'needs-input', stage: 'needs_input' as const },
      { id: 'accepted', stage: 'accepted' as const },
    ];

    expect(filterAgentTasksByStatusGroup(tasks, '')).toEqual(tasks);
    expect(filterAgentTasksByStatusGroup(tasks, 'queued').map((task) => task.id)).toEqual([
      'planned',
    ]);
    expect(filterAgentTasksByStatusGroup(tasks, 'in_progress').map((task) => task.id)).toEqual([
      'working',
    ]);
    expect(filterAgentTasksByStatusGroup(tasks, 'closed').map((task) => task.id)).toEqual([
      'accepted',
    ]);
  });

  it('flags live tasks awaiting cancellation acknowledgment', () => {
    expect(
      isAgentTaskCanceling({ stage: 'working', latest_run: { cancel_requested_at: 1_000 } }),
    ).toBe(true);
    expect(
      isAgentTaskCanceling({ stage: 'working', latest_run: { cancel_requested_at: null } }),
    ).toBe(false);
    expect(isAgentTaskCanceling({ stage: 'working', latest_run: null })).toBe(false);
    expect(
      isAgentTaskCanceling({ stage: 'canceled', latest_run: { cancel_requested_at: 1_000 } }),
    ).toBe(false);
    expect(
      isAgentTaskCanceling({ stage: 'accepted', latest_run: { cancel_requested_at: 1_000 } }),
    ).toBe(false);
  });

  it('turns failure reason codes into readable labels', () => {
    expect(agentTaskFailureLabel('agent_error')).toBe('The agent reported an error');
    expect(agentTaskFailureLabel('agent_exit_nonzero')).toBe('The agent exited with an error');
    expect(agentTaskFailureLabel('source_folder_unavailable')).toBe(
      'Source folder is unavailable on this computer',
    );
    expect(agentTaskFailureLabel('custom_failure')).toBe('custom_failure');
    expect(agentTaskFailureLabel(null)).toBeNull();
  });

  it('collapses whitespace and truncates prompt excerpts', () => {
    expect(promptExcerpt('  fix\n  the   bug  ')).toBe('fix the bug');
    expect(promptExcerpt('abcdef', 4)).toBe('abcd…');
  });

  it('resolves model labels from the runner capabilities', () => {
    expect(agentTaskModelLabel({ model: 'sonnet' }, runner())).toBe('Sonnet');
    expect(agentTaskModelLabel({ model: 'custom-model' }, runner())).toBe('custom-model');
    expect(agentTaskModelLabel({ model: 'sonnet' }, null)).toBe('sonnet');
    expect(agentTaskModelLabel({ model: null }, runner())).toBeNull();
  });

  it('formats durations, tokens, cache hits, and clocks', () => {
    expect(formatRunDuration(0)).toBe('0s');
    expect(formatRunDuration(12_400)).toBe('12s');
    expect(formatRunDuration(62_000)).toBe('1m 2s');
    expect(formatRunDuration(3_605_000)).toBe('1h 0m 5s');
    expect(formatCompactTokens(517)).toBe('517');
    expect(formatCompactTokens(12_200)).toBe('12.2K');
    expect(formatCompactTokens(517_000)).toBe('517K');
    expect(formatCompactTokens(1_200_000)).toBe('1.2M');
    expect(formatExactTokens(12_345)).toBe('12,345');
    expect(formatUsageLabel({ totalTokens: 12_200 })).toBe('Usage 12.2K tok');
    expect(formatCacheHitPercent(0, 100)).toBe('0');
    expect(formatCacheHitPercent(50, 100)).toBe('50');
    expect(formatCacheHitPercent(100, 100)).toBe('100');
    expect(formatCacheHitPercent(999, 1000)).toBe('99.9');
    expect(formatCacheHitPercent(5, 0)).toBeNull();
    const now = new Date(2026, 11, 26, 18, 30).getTime();
    expect(formatMessageClock(new Date(2026, 11, 26, 9, 5).getTime(), now)).toBe('09:05');
    expect(formatMessageClock(new Date(2026, 10, 2, 9, 5).getTime(), now)).toBe('11/2 09:05');
    expect(formatMessageClock(new Date(2025, 10, 2, 9, 5).getTime(), now)).toBe('2025-11-02 09:05');
    expect(formatTaskListTime(new Date(2026, 0, 2, 9, 5).getTime())).toBe('01/02 09:05');
    expect(formatTaskListTime(new Date(2025, 10, 2, 9, 5).getTime())).toBe('11/02 09:05');
    expect(formatTaskListAge(10_000, 10_000)).toBe('now');
    expect(formatTaskListAge(0, 5 * 60_000)).toBe('5m');
    expect(formatTaskListAge(0, 3 * 60 * 60_000)).toBe('3h');
    expect(formatTaskListAge(0, 4 * 24 * 60 * 60_000)).toBe('4d');
    expect(formatTaskListAge(0, 65 * 24 * 60 * 60_000)).toBe('2mo');
    expect(formatTaskListAge(0, 400 * 24 * 60 * 60_000)).toBe('1y');
    expect(formatTaskTimestamp(new Date(2026, 11, 26, 23, 34).getTime())).toBe('Dec 26, 23:34');
  });
});
