import type { LogStore } from '@provon/observability/log-store';
import type { OTelLogRecord } from '@provon/telemetry-schema';
import { describe, expect, it } from 'vitest';
import { buildDemoReports } from './telemetry.js';
import { seedEvaluationData } from './evaluations.js';

const ANCHOR_MS = Date.UTC(2026, 9, 10, 0, 0, 0);

class CapturingLogStore {
  readonly logs: Array<{ projectId: string; records: OTelLogRecord[] }> = [];

  async appendLogs(projectId: string, records: OTelLogRecord[]): Promise<void> {
    this.logs.push({ projectId, records });
  }
}

describe('seedEvaluationData', () => {
  it('writes differentiated judgements with a distinct judge-error boundary', async () => {
    const reports = buildDemoReports(ANCHOR_MS);
    const store = new CapturingLogStore();
    const projectId = 'pro_demo_evaluations';

    const result = await seedEvaluationData(store as unknown as LogStore, reports, projectId);

    const logs = store.logs.flatMap((entry) => entry.records);
    expect(result.evaluationRuns).toBeGreaterThan(0);
    expect(result.judgements).toBe(logs.length);

    // Every report we evaluated maps to one of the three workflow suites.
    const labels = new Set(logs.map((log) => log.attributes['gen_ai.evaluation.label']));
    expect(labels).toContain('pass');
    expect(labels).toContain('needs_review');
    expect(labels).toContain('unsafe');
    expect(labels).toContain('not_grounded');

    // Judge errors are a distinct event and severity, not folded into pass/fail.
    const judgeErrorLogs = logs.filter((log) => log.event_name === 'gen_ai.evaluation.judge_error');
    expect(judgeErrorLogs.length).toBeGreaterThan(0);
    for (const log of judgeErrorLogs) {
      expect(log.attributes['gen_ai.evaluation.label']).toBe('judge_error');
      expect(log.severity_text).toBe('ERROR');
      expect(log.body).toHaveProperty('judge_errors');
    }

    // Pass/fail result logs carry the standard event name.
    const resultLogs = logs.filter((log) => log.event_name === 'gen_ai.evaluation.result');
    expect(resultLogs.length).toBe(logs.length - judgeErrorLogs.length);

    // Labels and severities are internally consistent.
    for (const log of resultLogs) {
      const label = log.attributes['gen_ai.evaluation.label'];
      if (label === 'pass') {
        expect(log.severity_text).toBe('INFO');
      } else if (label === 'unsafe') {
        expect(log.severity_text).toBe('HIGH');
      } else if (label === 'needs_review') {
        expect(log.severity_text).toBe('MEDIUM');
      } else if (label === 'not_grounded') {
        expect(log.severity_text).toBe('LOW');
      } else {
        throw new Error(`unexpected label ${label}`);
      }
    }

    // Each judgement anchors to the workflow that owns its suite.
    const judgeNames = new Set(logs.map((log) => log.attributes['gen_ai.evaluation.name']));
    expect(judgeNames).toEqual(
      new Set(['support-quality-judge', 'tool-safety-judge', 'knowledge-groundedness-judge']),
    );

    // Workflow run anchors are present and shaped like derived ids.
    for (const log of logs) {
      expect(log.attributes['workflow.run_id']).toMatch(/^[a-z0-9]+$/);
      expect(log.attributes['workflow.step_run_id']).toMatch(/^[a-z0-9]+$/);
      expect(log.attributes['workflow.step_run_id']).not.toBe(log.attributes['workflow.run_id']);
    }
  });
});
