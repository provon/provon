import { Command, InvalidArgumentError } from 'commander';
import { parsePositiveInteger } from '../parsing.js';
import {
  FINDING_WORK_ITEM_PROVIDERS,
  type FindingWorkItem,
  type FindingWorkItemProvider,
} from '@provon/diagnostics/work-items';
import {
  FINDING_DISMISSAL_REASONS,
  FINDING_RESOLUTION_STATUSES,
  FINDING_REVIEW_STATUSES,
  type FindingDismissalReason,
  type FindingResolutionStatus,
  type FindingReviewStatus,
} from '@provon/diagnostics/types';
import { CliCommandInputError } from '../cli-errors.js';
import { type CliRuntime } from '../cli-runtime.js';
import { configureCommandIo, runApiAction } from '../command-action.js';
import { writeSuccess } from '../output.js';

type ManualFindingResolutionStatus = 'resolved' | 'unresolved';

interface FindingWithWorkItem {
  id: string;
  workItem: FindingWorkItem | null;
  [key: string]: unknown;
}

interface FindingListResponse {
  findings: FindingWithWorkItem[];
}

interface FindingListOptions {
  reviewStatus?: FindingReviewStatus;
  resolutionStatus?: FindingResolutionStatus;
  severity?: string;
  stage?: string;
  tracker?: string;
  queue?: string;
  search?: string;
  minScore?: number;
  minConfidence?: number;
  lastSeenAfter?: number;
  lastSeenBefore?: number;
  cursor?: string;
  limit?: number;
}

interface FindingUpdateOptions {
  reviewStatus?: FindingReviewStatus;
  dismissalReason?: FindingDismissalReason;
  resolutionStatus?: ManualFindingResolutionStatus;
}

interface FindingHandoffOptions {
  provider: FindingWorkItemProvider;
  destination: Record<string, string>;
}

export function registerFindingCommands(program: Command, runtime: CliRuntime): void {
  const findings = new Command('findings').description(
    'Inspect, review, and hand off diagnostic findings.',
  );
  configureCommandIo(findings, runtime);

  const listCommand = findings
    .command('list')
    .description('List diagnostic findings for the current project.')
    .option(
      '--review-status <status>',
      'review status: unreviewed, confirmed, or dismissed',
      parseReviewStatus,
    )
    .option(
      '--resolution-status <status>',
      `manual resolution status: ${FINDING_RESOLUTION_STATUSES.join(', ')}`,
      parseResolutionStatus,
    )
    .option('--severity <list>', 'comma-separated severity filter, e.g. critical,high')
    .option('--stage <list>', 'comma-separated stage filter')
    .option('--tracker <list>', 'comma-separated tracker filter')
    .option('--queue <queue>', 'finding queue filter')
    .option('--search <text>', 'search title, summary, and evidence text')
    .option('--min-score <score>', 'minimum diagnostic score from 0 to 1', parseDiagnosticScore)
    .option(
      '--min-confidence <confidence>',
      'minimum Finding confidence from 0 to 1',
      parseDiagnosticScore,
    )
    .option(
      '--last-seen-after <timestamp>',
      'minimum last-seen Unix timestamp in milliseconds',
      parseTimestamp,
    )
    .option(
      '--last-seen-before <timestamp>',
      'exclusive maximum last-seen Unix timestamp in milliseconds',
      parseTimestamp,
    )
    .option('--cursor <cursor>', 'pagination cursor from a previous response')
    .option('--limit <n>', 'maximum findings to return, from 1 to 500', parseListLimit);
  listCommand.action((options: FindingListOptions) =>
    runApiAction(runtime, listCommand, async (client) => {
      client.requireProjectId();
      const result = await client.listFindings<FindingListResponse>({
        reviewStatus: options.reviewStatus,
        resolutionStatus: options.resolutionStatus,
        severity: options.severity,
        stage: options.stage,
        tracker: options.tracker,
        queue: options.queue,
        search: options.search,
        minDiagnosticScore: options.minScore,
        minConfidence: options.minConfidence,
        lastSeenAfter: options.lastSeenAfter,
        lastSeenBefore: options.lastSeenBefore,
        cursor: options.cursor,
        limit: options.limit,
      });
      writeSuccess(runtime, result);
    }),
  );

  const getCommand = findings
    .command('get')
    .description('Fetch one diagnostic finding with its evidence and work item.')
    .argument('<finding-id>', 'finding id');
  getCommand.action((findingId: string) =>
    runApiAction(runtime, getCommand, async (client) => {
      client.requireProjectId();
      writeSuccess(runtime, await client.getFinding<FindingWithWorkItem>(findingId));
    }),
  );

  const updateCommand = findings
    .command('update')
    .description('Update the human review or manual resolution status of a finding.')
    .argument('<finding-id>', 'finding id')
    .option(
      '--review-status <status>',
      'review status: unreviewed, confirmed, or dismissed',
      parseReviewStatus,
    )
    .option(
      '--resolution-status <status>',
      'manual resolution status: resolved or unresolved',
      parseResolutionStatus,
    )
    .option(
      '--dismissal-reason <reason>',
      `required with --review-status dismissed: ${FINDING_DISMISSAL_REASONS.join(', ')}`,
      parseDismissalReason,
    );
  updateCommand.action((findingId: string, options: FindingUpdateOptions) =>
    runApiAction(runtime, updateCommand, async (client) => {
      client.requireProjectId();
      if (options.reviewStatus && options.resolutionStatus) {
        throw new CliCommandInputError(
          'findings.conflicting_update',
          'Update review status and resolution status in separate commands.',
        );
      }
      if (options.reviewStatus === 'dismissed' && !options.dismissalReason) {
        throw new CliCommandInputError(
          'findings.dismissal_reason_required',
          'Provide --dismissal-reason when dismissing a Finding.',
        );
      }
      if (options.dismissalReason && options.reviewStatus !== 'dismissed') {
        throw new CliCommandInputError(
          'findings.unexpected_dismissal_reason',
          '--dismissal-reason is only valid with --review-status dismissed.',
        );
      }
      const input = {
        ...(options.reviewStatus ? { reviewStatus: options.reviewStatus } : {}),
        ...(options.dismissalReason ? { dismissalReason: options.dismissalReason } : {}),
        ...(options.resolutionStatus ? { resolutionStatus: options.resolutionStatus } : {}),
      };
      if (Object.keys(input).length === 0) {
        throw new CliCommandInputError(
          'findings.empty_update',
          'Provide --review-status or --resolution-status.',
        );
      }
      writeSuccess(runtime, await client.updateFinding<FindingWithWorkItem>(findingId, input));
    }),
  );

  const handoffCommand = findings
    .command('handoff')
    .description('Create an external work item for a finding.')
    .argument('<finding-id>', 'finding id')
    .requiredOption(
      '--provider <provider>',
      'work item provider: github, gitlab, linear, or jira',
      parseWorkItemProvider,
    )
    .option(
      '--destination <key=value>',
      'provider destination field; repeat for multiple fields',
      collectDestination,
      {},
    );
  handoffCommand.action((findingId: string, options: FindingHandoffOptions) =>
    runApiAction(runtime, handoffCommand, async (client) => {
      client.requireProjectId();
      writeSuccess(
        runtime,
        await client.startFindingHandoff<FindingWithWorkItem>(findingId, {
          provider: options.provider,
          ...(Object.keys(options.destination).length > 0
            ? { destination: options.destination }
            : {}),
        }),
      );
    }),
  );

  const workItems = findings
    .command('work-items')
    .description('Manage external work items linked to a finding.');
  configureCommandIo(workItems, runtime);

  const listWorkItems = workItems
    .command('list')
    .description('List work items linked to a finding.')
    .argument('<finding-id>', 'finding id');
  listWorkItems.action((findingId: string) =>
    runApiAction(runtime, listWorkItems, async (client) => {
      client.requireProjectId();
      writeSuccess(runtime, await client.listFindingWorkItems<unknown>(findingId));
    }),
  );

  const getWorkItem = workItems
    .command('get')
    .description('Fetch one finding work item.')
    .argument('<finding-id>', 'finding id')
    .argument('<work-item-id>', 'work item id');
  getWorkItem.action((findingId: string, workItemId: string) =>
    runApiAction(runtime, getWorkItem, async (client) => {
      client.requireProjectId();
      writeSuccess(runtime, await client.getFindingWorkItem<unknown>(findingId, workItemId));
    }),
  );

  const syncWorkItem = workItems
    .command('sync')
    .description('Sync a finding work item state with its external provider.')
    .argument('<finding-id>', 'finding id')
    .argument('<work-item-id>', 'work item id');
  syncWorkItem.action((findingId: string, workItemId: string) =>
    runApiAction(runtime, syncWorkItem, async (client) => {
      client.requireProjectId();
      writeSuccess(
        runtime,
        await client.syncFindingWorkItem<FindingWithWorkItem>(findingId, workItemId),
      );
    }),
  );

  const handoffs = findings
    .command('handoffs')
    .description('Manage external work item creation attempts.');
  configureCommandIo(handoffs, runtime);

  const retryHandoff = handoffs
    .command('retry')
    .description('Retry a failed finding handoff.')
    .argument('<finding-id>', 'finding id')
    .argument('<handoff-id>', 'handoff id');
  retryHandoff.action((findingId: string, handoffId: string) =>
    runApiAction(runtime, retryHandoff, async (client) => {
      client.requireProjectId();
      writeSuccess(
        runtime,
        await client.retryFindingHandoff<FindingWithWorkItem>(findingId, handoffId),
      );
    }),
  );

  const abandonHandoff = handoffs
    .command('abandon')
    .description('Abandon a failed finding handoff.')
    .argument('<finding-id>', 'finding id')
    .argument('<handoff-id>', 'handoff id');
  abandonHandoff.action((findingId: string, handoffId: string) =>
    runApiAction(runtime, abandonHandoff, async (client) => {
      client.requireProjectId();
      writeSuccess(
        runtime,
        await client.abandonFindingHandoff<FindingWithWorkItem>(findingId, handoffId),
      );
    }),
  );

  const replaceWorkItem = workItems
    .command('replace')
    .description('Replace a finding work item with a new external work item.')
    .argument('<finding-id>', 'finding id')
    .argument('<work-item-id>', 'work item id')
    .requiredOption(
      '--provider <provider>',
      'work item provider: github, gitlab, linear, or jira',
      parseWorkItemProvider,
    )
    .option(
      '--destination <key=value>',
      'provider destination field; repeat for multiple fields',
      collectDestination,
      {},
    );
  replaceWorkItem.action((findingId: string, workItemId: string, options: FindingHandoffOptions) =>
    runApiAction(runtime, replaceWorkItem, async (client) => {
      client.requireProjectId();
      writeSuccess(
        runtime,
        await client.replaceFindingWorkItem<FindingWithWorkItem>(findingId, workItemId, {
          provider: options.provider,
          ...(Object.keys(options.destination).length > 0
            ? { destination: options.destination }
            : {}),
        }),
      );
    }),
  );

  const discoverCommand = findings
    .command('discover')
    .description('Submit diagnostics for the most recent project conversation.');
  discoverCommand.action(() =>
    runApiAction(runtime, discoverCommand, async (client) => {
      client.requireProjectId();
      writeSuccess(runtime, await client.discoverLatestFindings<unknown>());
    }),
  );

  const runCommand = findings
    .command('run')
    .description('Query a submitted diagnostic run.')
    .argument('<conversation-id>', 'conversation id')
    .requiredOption('--revision <revision>', 'revision returned by discover or analyze');
  runCommand.action((conversationId: string, options: { revision: string }) =>
    runApiAction(runtime, runCommand, async (client) => {
      client.requireProjectId();
      writeSuccess(runtime, await client.getDiagnosticRun(conversationId, options.revision));
    }),
  );

  const analyzeCommand = findings
    .command('analyze')
    .description('Enqueue diagnostic analysis for a specific conversation.')
    .argument('<conversation-id>', 'conversation id')
    .option('--last-activity-at <ms>', 'last activity timestamp', parseTimestamp)
    .option('--trace-id <id>', 'trace id; repeat for multiple', collectTraceId, []);
  analyzeCommand.action((conversationId: string, options: AnalyzeOptions) =>
    runApiAction(runtime, analyzeCommand, async (client) => {
      client.requireProjectId();
      const body: Record<string, unknown> = {
        conversationId,
        lastActivityAt: options.lastActivityAt ?? Date.now(),
      };
      if (options.traceIds.length > 0) body.traceIds = options.traceIds;
      writeSuccess(runtime, await client.enqueueDiagnosticAnalysisForConversation<unknown>(body));
    }),
  );

  const rulesCommand = findings.command('rules').description('Manage diagnostic rules.');
  configureCommandIo(rulesCommand, runtime);

  const getRule = rulesCommand
    .command('get')
    .description('Fetch one diagnostic rule.')
    .argument('<rule-id>', 'rule id');
  getRule.action((ruleId: string) =>
    runApiAction(runtime, getRule, async (client) => {
      client.requireProjectId();
      writeSuccess(runtime, await client.getDiagnosticRule<unknown>(ruleId));
    }),
  );

  const listRules = rulesCommand
    .command('list')
    .description('List diagnostic rules for the project.');
  listRules.action(() =>
    runApiAction(runtime, listRules, async (client) => {
      client.requireProjectId();
      writeSuccess(runtime, await client.listDiagnosticRules<unknown>());
    }),
  );

  const enableRule = rulesCommand
    .command('enable')
    .description('Enable a diagnostic rule.')
    .argument('<rule-id>', 'rule id');
  enableRule.action((ruleId: string) =>
    runApiAction(runtime, enableRule, async (client) => {
      client.requireProjectId();
      const result = await client.updateDiagnosticRule<{ rule: unknown }>(ruleId, {
        status: 'enabled',
      });
      writeSuccess(runtime, result.rule ?? result);
    }),
  );

  const disableRule = rulesCommand
    .command('disable')
    .description('Disable a diagnostic rule.')
    .argument('<rule-id>', 'rule id');
  disableRule.action((ruleId: string) =>
    runApiAction(runtime, disableRule, async (client) => {
      client.requireProjectId();
      const result = await client.updateDiagnosticRule<{ rule: unknown }>(ruleId, {
        status: 'disabled',
      });
      writeSuccess(runtime, result.rule ?? result);
    }),
  );

  const configureRule = rulesCommand
    .command('configure')
    .description('Update diagnostic rule configuration JSON.')
    .argument('<rule-id>', 'rule id')
    .argument('<configuration-json>', 'JSON configuration object');
  configureRule.action((ruleId: string, configurationJson: string) =>
    runApiAction(runtime, configureRule, async (client) => {
      client.requireProjectId();
      const configuration = parseJsonObject(configurationJson, 'configuration');
      const result = await client.updateDiagnosticRule<{ rule: unknown }>(ruleId, {
        configuration,
      });
      writeSuccess(runtime, result.rule ?? result);
    }),
  );

  const backfillRule = rulesCommand
    .command('backfill')
    .description('Run a diagnostic rule over historical conversations.')
    .argument('<rule-id>', 'rule id')
    .requiredOption('--start <ms>', 'start timestamp', parseTimestamp)
    .requiredOption('--end <ms>', 'end timestamp', parseTimestamp)
    .option('--max-conversations <n>', 'maximum conversations', parsePositiveInteger);
  backfillRule.action((ruleId: string, options: BackfillOptions) =>
    runApiAction(runtime, backfillRule, async (client) => {
      client.requireProjectId();
      const body: Record<string, unknown> = {
        startMs: options.start,
        endMs: options.end,
      };
      if (options.maxConversations !== undefined) body.maxConversations = options.maxConversations;
      writeSuccess(runtime, await client.enqueueDiagnosticRuleBackfill<unknown>(ruleId, body));
    }),
  );

  program.addCommand(findings);
}

interface AnalyzeOptions {
  lastActivityAt?: number;
  traceIds: string[];
}

interface BackfillOptions {
  start: number;
  end: number;
  maxConversations?: number;
}

function collectTraceId(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function parseJsonObject(value: string, label: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through to error
  }
  throw new CliCommandInputError('findings.invalid_json', `${label} must be a valid JSON object.`);
}

function parseReviewStatus(value: string): FindingReviewStatus {
  if ((FINDING_REVIEW_STATUSES as readonly string[]).includes(value)) {
    return value as FindingReviewStatus;
  }
  throw new InvalidArgumentError(`expected one of: ${FINDING_REVIEW_STATUSES.join(', ')}`);
}

function parseDismissalReason(value: string): FindingDismissalReason {
  if ((FINDING_DISMISSAL_REASONS as readonly string[]).includes(value)) {
    return value as FindingDismissalReason;
  }
  throw new InvalidArgumentError(`expected one of: ${FINDING_DISMISSAL_REASONS.join(', ')}`);
}

function parseResolutionStatus(value: string): ManualFindingResolutionStatus {
  if (value === 'resolved' || value === 'unresolved') return value;
  throw new InvalidArgumentError('expected resolved or unresolved');
}

function parseWorkItemProvider(value: string): FindingWorkItemProvider {
  if ((FINDING_WORK_ITEM_PROVIDERS as readonly string[]).includes(value)) {
    return value as FindingWorkItemProvider;
  }
  throw new InvalidArgumentError(`expected one of: ${FINDING_WORK_ITEM_PROVIDERS.join(', ')}`);
}

function parseDiagnosticScore(value: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new InvalidArgumentError('expected a number from 0 to 1');
  }
  return parsed;
}

function parseTimestamp(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new InvalidArgumentError('expected a non-negative Unix timestamp in milliseconds');
  }
  return parsed;
}

function parseListLimit(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 500) {
    throw new InvalidArgumentError('expected an integer from 1 to 500');
  }
  return parsed;
}

function collectDestination(
  value: string,
  previous: Record<string, string>,
): Record<string, string> {
  const separator = value.indexOf('=');
  const key = separator < 0 ? '' : value.slice(0, separator).trim();
  const destinationValue = separator < 0 ? '' : value.slice(separator + 1).trim();
  if (!key || !destinationValue) {
    throw new InvalidArgumentError('expected key=value');
  }
  return { ...previous, [key]: destinationValue };
}
