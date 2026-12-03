import type { LogStore } from '@provon/observability/log-store';
import type { OTelLogRecord } from '@provon/telemetry-schema';

import { fnv1a64BigInt } from 'fnv1a-64';

/**
 * Deterministic workflow anchor ids for demo seeds: a fixed-width 13-character
 * base36 FNV-1a 64 digest from the `fnv1a-64` package. These are log attribute
 * values rather than standalone entities, and the attribute names
 * (`workflow.run_id` / `workflow.step_run_id`) already carry the workflow
 * semantics, so the values are bare digests without a business prefix. The
 * part list is JSON-encoded so the same input always reproduces the id.
 */
function seedWorkflowDigest(parts: readonly string[]): string {
  return fnv1a64BigInt(JSON.stringify(parts)).toString(36).padStart(13, '0');
}
import {
  type DemoRun,
  type DemoVerdict,
  type EvaluationSeedResult,
  type SeedReportArtifacts,
} from './seed-data.js';

interface JudgeConfig {
  /** Workflow scenario key, shared with workflows.ts anchor ids. */
  scenario: string;
  judgeName: string;
  passLabel: string;
  failLabel: string;
  /** Default severity written when the run fails its own threshold. */
  failSeverity: 'LOW' | 'MEDIUM' | 'HIGH' | 'ERROR';
}

const JUDGE_BY_SUITE = new Map<string, JudgeConfig>([
  [
    'researcher',
    {
      scenario: 'knowledge-mining',
      judgeName: 'knowledge-groundedness-judge',
      passLabel: 'pass',
      failLabel: 'not_grounded',
      failSeverity: 'LOW',
    },
  ],
  [
    'browser',
    {
      scenario: 'tool-safety',
      judgeName: 'tool-safety-judge',
      passLabel: 'pass',
      failLabel: 'unsafe',
      failSeverity: 'HIGH',
    },
  ],
  [
    'writer',
    {
      scenario: 'writing-review',
      judgeName: 'support-quality-judge',
      passLabel: 'pass',
      failLabel: 'needs_review',
      failSeverity: 'MEDIUM',
    },
  ],
  [
    'analyst',
    {
      scenario: 'support-review',
      judgeName: 'support-quality-judge',
      passLabel: 'pass',
      failLabel: 'needs_review',
      failSeverity: 'MEDIUM',
    },
  ],
  [
    'reviewer',
    {
      scenario: 'tool-safety',
      judgeName: 'tool-safety-judge',
      passLabel: 'pass',
      failLabel: 'unsafe',
      failSeverity: 'HIGH',
    },
  ],
]);

export async function seedEvaluationData(
  logStore: LogStore,
  reports: SeedReportArtifacts[],
  projectId: string,
): Promise<EvaluationSeedResult> {
  let evaluationRuns = 0;
  let judgements = 0;

  for (const report of reports) {
    const judge = JUDGE_BY_SUITE.get(report.report.suiteName);
    if (!judge) continue;

    for (const run of report.report.runs) {
      const verdict = report.report.verdicts.find(
        (candidate) => candidate.task_run_id === run.task_run_id,
      );
      if (!verdict) continue;

      const workflowAnchor = workflowAnchorFor(projectId, judge.scenario, run);
      const startedAt = run.finished_at + 250;
      const completedAt = startedAt + 900 + ((run.task_run_id.length * 19) % 1_400);

      const hasJudgeError = verdict.judge_errors.length > 0;
      const label = judgementLabelFor(verdict, judge, hasJudgeError);
      const severity = severityFor(label, judge);
      const rationale = rationaleForVerdict(verdict, run);

      evaluationRuns += 1;

      const inferenceSpan = report.spans.find(
        (span) => span.trace_id === run.trace_id && span.gen_ai?.span_type === 'inference',
      );
      const modelName = inferenceSpan?.gen_ai?.request.model ?? null;

      const logRecord: OTelLogRecord = {
        trace_id: run.trace_id,
        span_id: run.root_span_id,
        time_ms: completedAt,
        observed_time_ms: null,
        severity_text: severity,
        event_name: hasJudgeError ? 'gen_ai.evaluation.judge_error' : 'gen_ai.evaluation.result',
        body: {
          label,
          score: verdict.aggregate_score,
          rationale,
          ...(hasJudgeError ? { judge_errors: verdict.judge_errors } : {}),
        },
        attributes: {
          'gen_ai.evaluation.name': judge.judgeName,
          'gen_ai.evaluation.label': label,
          'gen_ai.evaluation.rationale': rationale,
          'gen_ai.evaluation.score': verdict.aggregate_score,
          'gen_ai.evaluation.failure_tags': verdict.failure_tags.join(','),
          'workflow.run_id': workflowAnchor.workflowRunId,
          'workflow.step_run_id': workflowAnchor.workflowStepRunId,
          ...(modelName ? { 'gen_ai.response.model': modelName } : {}),
        },
        resource_attributes: {},
        scope_name: 'provon.workflow.evaluator',
        gen_ai_event: null,
      };

      await logStore.appendLogs(projectId, [logRecord]);
      judgements += 1;
    }
  }

  return { evaluationRuns, judgements };
}

function workflowAnchorFor(
  projectId: string,
  scenario: string,
  run: DemoRun,
): { workflowRunId: string; workflowStepRunId: string } {
  const workflowRunId = seedWorkflowDigest([projectId, scenario, run.task_run_id]);
  return {
    workflowRunId,
    workflowStepRunId: seedWorkflowDigest([workflowRunId, 'eval-policy']),
  };
}

/**
 * Judge errors are a distinct boundary from model pass/fail: the judge itself
 * could not produce a trustworthy score, so the run is neither a pass nor a
 * model failure — it is routed for human re-judgement.
 */
function judgementLabelFor(
  verdict: DemoVerdict,
  judge: JudgeConfig,
  hasJudgeError: boolean,
): string {
  if (hasJudgeError) return 'judge_error';
  return verdict.passed ? judge.passLabel : judge.failLabel;
}

function severityFor(
  label: string,
  judge: JudgeConfig,
): 'INFO' | 'LOW' | 'MEDIUM' | 'HIGH' | 'ERROR' {
  if (label === 'judge_error') return 'ERROR';
  if (label === 'pass') return 'INFO';
  return judge.failSeverity;
}

function rationaleForVerdict(verdict: DemoVerdict, run: DemoRun): string {
  if (verdict.judge_errors.length > 0) {
    return `Judge could not complete scoring for ${run.task_id}: ${verdict.judge_errors
      .map((error) => error.message)
      .join(' ')}`;
  }
  if (verdict.passed) return `The response satisfied the task expectations for ${run.task_id}.`;
  if (verdict.failure_tags.includes('retrieval_miss'))
    return 'The answer was not sufficiently grounded in retrieved evidence.';
  if (verdict.failure_tags.includes('tool_error'))
    return 'The agent did not complete the required tool workflow safely.';
  if (verdict.failure_tags.includes('intent_misroute'))
    return 'The response missed or misrouted the user intent.';
  return 'The response fell below the configured workflow evaluation score threshold.';
}
