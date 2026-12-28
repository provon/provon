import {
  checkConversations,
  type CheckRuleSetExecutionResult,
  type CheckConversationsOptions as EngineCheckOptions,
} from '../checks/check-conversations.js';
import { CheckRuleConfigurationConflictError } from '@provon/checks/rules/execution';
import { createReplayedSignalReviewer } from '../checks/replayed-reviewer.js';
import {
  CHECK_RULE_KEYS,
  isCheckRuleKey,
  type CheckRuleKey,
} from '@provon/checks/rules/definitions';
import { conversationTrajectoriesFromSpans } from '@provon/observability/conversation/trajectory-projection';
import { readFile } from 'node:fs/promises';
import { InvalidArgumentError, Command } from 'commander';
import { CliCommandInputError } from '../cli-errors.js';
import { type CliRuntime } from '../cli-runtime.js';
import { configureCommandIo, runCommandAction } from '../command-action.js';
import { expandHomePath } from '../parsing.js';
import {
  TRACE_SOURCE_INPUT_FORMATS,
  loadTraceSource,
  type TraceSourceInputFormat,
} from '../transcripts/trace-source-loader.js';
import { writeSuccess } from '../output.js';
import {
  CHECK_PROFILES,
  isCheckProfile,
  type CheckProfile,
} from '@provon/checks/conversation-check';

interface CheckOptions {
  inputFormat: TraceSourceInputFormat;
  mode: CheckProfile;
  rule: CheckRuleKey[];
  minScore?: number;
  minConfidence?: number;
  reviewResponse?: string;
  includeAssessments?: boolean;
}

interface ReviewResponseEnvelope {
  responses: Record<string, unknown>[];
}

export function registerCheckCommands(program: Command, runtime: CliRuntime): void {
  const check = new Command('check')
    .description('Check trace evidence from a file, directory, bundle, or stdin.')
    .argument('<source>', 'trace file, transcript directory, Provon trace bundle, or - for stdin')
    .option(
      '--input-format <format>',
      `input format: ${TRACE_SOURCE_INPUT_FORMATS.join(', ')}`,
      parseInputFormat,
      'auto',
    )
    .option(
      '--rule <key>',
      `built-in check rule; repeat to select multiple (${CHECK_RULE_KEYS.join(', ')})`,
      collectCheckRule,
      [],
    )
    .option('--min-score <score>', 'minimum check signal score', parseBoundedNumber)
    .option('--min-confidence <confidence>', 'minimum Finding confidence', parseBoundedNumber)
    .option(
      '--mode <profile>',
      `check profile: ${CHECK_PROFILES.join(', ')} (offline default: rule-signals; use reviewed-check with --review-response)`,
      parseCheckProfile,
      'rule-signals',
    )
    .option(
      '--review-response <path>',
      'Agent review response JSON file, or - for stdin (reviewed-check mode only)',
    )
    .option('--include-assessments', 'include every signal decision, including withheld signals');
  configureCommandIo(check, runtime);

  check.action((source: string, options: CheckOptions) =>
    runCommandAction(runtime, async () => {
      if (source === '-' && options.reviewResponse === '-') {
        throw new CliCommandInputError(
          'check.stdin_conflict',
          'Trace input and review response cannot both read from stdin.',
        );
      }
      if (options.mode === 'rule-signals' && options.reviewResponse !== undefined) {
        throw new CliCommandInputError(
          'check.review_response_without_review_mode',
          '--review-response only applies to reviewed-check mode; rule-signals never performs semantic review.',
        );
      }
      const resolvedSource = expandHomePath(source, runtime.env);
      let loaded;
      try {
        loaded = await loadTraceSource({
          source: resolvedSource,
          format: options.inputFormat,
          readStdin: runtime.readStdin,
        });
      } catch (error) {
        throw new CliCommandInputError(
          'check.invalid_source',
          error instanceof Error ? error.message : String(error),
          { details: { source } },
        );
      }
      const trajectories = conversationTrajectoriesFromSpans(loaded.spans);
      if (trajectories.length === 0) {
        throw new CliCommandInputError(
          'check.no_trajectories',
          'The input contains spans but no checkable conversation trajectory.',
        );
      }

      const responses = options.reviewResponse
        ? await readReviewResponses(options.reviewResponse, runtime)
        : null;
      const reviewer = responses ? createReplayedSignalReviewer(responses.responses) : null;

      const engineOptions: EngineCheckOptions = {
        profile: options.mode,
        ruleKeys: options.rule,
        minScore: options.minScore,
        minConfidence: options.minConfidence,
      };
      let result;
      try {
        result = await checkConversations({
          trajectories,
          options: engineOptions,
          reviewer,
        });
      } catch (error) {
        if (error instanceof CheckRuleConfigurationConflictError) {
          throw new CliCommandInputError('check.rule_configuration_conflict', error.message);
        }
        throw error;
      }

      if (responses && result.reviewErrors.length > 0) {
        throw new CliCommandInputError('check.invalid_review_response', result.reviewErrors[0]!, {
          details: { errors: result.reviewErrors },
        });
      }
      // A structurally valid verdict can still fail admission (missing cited
      // facts/evidence) and publish nothing. Surface that instead of reporting
      // an indistinguishable "clean" completion.
      const reviewWarnings: string[] = [];
      if (responses && result.findings.length === 0 && result.signalAssessments.length > 0) {
        reviewWarnings.push(
          'The review response was applied but no Finding was published: verdicts were dismissed/inconclusive or lacked the supporting facts required by admission. Re-run with --include-assessments to inspect each signal.',
        );
      }
      if (result.reviewCueCount > 0 && result.findings.length === 0) {
        reviewWarnings.push(
          `${result.reviewCueCount} neutral review cue(s) were found but rule-signals does not publish them. Re-run with --mode reviewed-check to adjudicate whether they are findings.`,
        );
      }
      if (loaded.spans.some((span) => span.attributes?.['provon.content.redacted'] === true)) {
        reviewWarnings.push(
          'The trace was captured with summary/redacted content. Structured status and tool names remain available, but argument-, content-, and claim-based check has reduced evidence.',
        );
      }

      const traceIds = [...new Set(loaded.spans.map((span) => span.trace_id))].sort();

      writeSuccess(
        runtime,
        {
          status: result.reviewRequests.length > 0 ? 'needs_review' : 'completed',
          capability: result.capability,
          source: {
            path: loaded.source,
            inputFormat: loaded.inputFormat,
            files: loaded.files,
          },
          summary: {
            spanCount: loaded.spans.length,
            traceCount: traceIds.length,
            conversationCount: trajectories.length,
            conversationRunCount: result.executions.length,
            skippedConversationRunCount: result.executions.filter(
              (execution: CheckRuleSetExecutionResult) => execution.status === 'skipped',
            ).length,
            findingCount: result.findings.length,
            reviewCueCount: result.reviewCueCount,
            /** Leads queued for review (old pendingReviewCount). */
            leadQueueCount: result.reviewRequests.reduce(
              (count, request) => count + request.signals.length,
              0,
            ),
            rejectedRecordCount: loaded.rejected.length,
          },
          funnel: result.funnel,
          traceIds,
          findings: result.findings,
          /** Leads awaiting adjudication by the review queue. */
          reviewQueue: result.reviewRequests,
          ...(options.includeAssessments ? { signalAssessments: result.signalAssessments } : {}),
        },
        {
          warnings: [
            ...reviewWarnings,
            ...loaded.warnings,
            ...loaded.rejected.map((item) => `${item.file} record ${item.index}: ${item.reason}`),
          ],
          nextActions:
            result.reviewRequests.length > 0
              ? [
                  {
                    label: 'Finalize with current Agent review',
                    command: `provon check ${shellArgument(source)} --mode reviewed-check --review-response <response.json>`,
                  },
                ]
              : [],
        },
      );
    }),
  );

  program.addCommand(check);
}

async function readReviewResponses(
  path: string,
  runtime: CliRuntime,
): Promise<ReviewResponseEnvelope> {
  const bytes =
    path === '-' ? await runtime.readStdin() : await readFile(expandHomePath(path, runtime.env));
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    throw new CliCommandInputError(
      'check.invalid_review_response',
      'Review response must be valid JSON.',
    );
  }
  const responses =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'responses' in parsed
      ? (parsed as { responses?: unknown }).responses
      : [parsed];
  if (
    !Array.isArray(responses) ||
    responses.some(
      (response) => !response || typeof response !== 'object' || Array.isArray(response),
    )
  ) {
    throw new CliCommandInputError(
      'check.invalid_review_response',
      'Review response must be an object or an object containing a responses array.',
    );
  }
  return { responses: responses as Record<string, unknown>[] };
}

function parseInputFormat(value: string): TraceSourceInputFormat {
  if ((TRACE_SOURCE_INPUT_FORMATS as readonly string[]).includes(value)) {
    return value as TraceSourceInputFormat;
  }
  throw new InvalidArgumentError(`expected one of: ${TRACE_SOURCE_INPUT_FORMATS.join(', ')}`);
}

function parseCheckProfile(value: string): CheckProfile {
  if (isCheckProfile(value)) {
    return value;
  }
  throw new InvalidArgumentError(`expected one of: ${CHECK_PROFILES.join(', ')}`);
}

function collectCheckRule(value: string, previous: CheckRuleKey[]): CheckRuleKey[] {
  if (!isCheckRuleKey(value)) {
    throw new InvalidArgumentError(`expected one of: ${CHECK_RULE_KEYS.join(', ')}`);
  }
  return [...previous, value];
}

function parseBoundedNumber(value: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new InvalidArgumentError('expected a number between 0 and 1');
  }
  return parsed;
}

function shellArgument(value: string): string {
  return /^[a-zA-Z0-9_./~-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}
