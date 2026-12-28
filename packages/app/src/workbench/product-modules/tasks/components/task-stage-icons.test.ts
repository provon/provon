import { describe, expect, it } from 'vitest';
import { AGENT_TASK_STAGES, AGENT_TASK_STATUS_GROUPS } from '@provon/tasks/tasks';
import {
  agentTaskCancelingIcon,
  agentTaskStageIcon,
  agentTaskStatusIcons,
} from './task-stage-icons';

describe('agent task stage icons', () => {
  it('provides one icon per coarse status group and resolves every stage', () => {
    for (const group of AGENT_TASK_STATUS_GROUPS) {
      expect(agentTaskStatusIcons[group]).toBeTruthy();
    }
    for (const stage of AGENT_TASK_STAGES) {
      expect(agentTaskStageIcon(stage)).toBeTruthy();
    }
    expect(agentTaskStageIcon('planned')).toBe(agentTaskStageIcon('waiting'));
    expect(agentTaskStageIcon('accepted')).not.toBe(agentTaskStageIcon('canceled'));
    expect(agentTaskCancelingIcon).toBeTruthy();
  });
});
