import type { TaskRunnerLaunchProfile } from './launch-profile.js';

export {
  DEFAULT_TASK_RUNNER_LAUNCH_PROFILE,
  MAX_TASK_RUNNER_ARGUMENTS,
  MAX_TASK_RUNNER_ARGUMENTS_TEXT_LENGTH,
  MAX_TASK_RUNNER_ARGUMENT_LENGTH,
  MAX_TASK_RUNNER_COMMAND_LENGTH,
  TaskRunnerLaunchProfileError,
  defaultTaskRunnerLaunchProfile,
  formatTaskRunnerLaunchArguments,
  parseTaskRunnerLaunchArguments,
  parseTaskRunnerLaunchProfile,
  type TaskRunnerLaunchProfile,
} from './launch-profile.js';

/**
 * Agent Tasks domain model.
 *
 * An AgentTask is a team work item: its goal, the team's comments and answers,
 * and the stage it is in. Each execution attempt is an AgentTaskRun claimed by
 * a task runner; one task can accumulate several runs over its life (a question
 * answer, requested changes, or a retry).
 *
 * A TaskRunner is a registration for one coding agent on one device in one
 * organization. Tasks remain project work: a task created in any project of
 * that organization can choose an organization runner, and the claimed run
 * carries its project id so the agent works in that project. A single
 * `provon runner` process can serve several registrations. Runs are bound to
 * the runner chosen when the task is created, so work for an offline machine
 * waits in the queue until that machine comes back.
 */

/** What the team needs to know about a task right now. */
export type AgentTaskStage =
  | 'queued'
  | 'working'
  | 'needs_input'
  | 'review'
  | 'accepted'
  | 'canceled';

/** Lifecycle of one execution run claimed by a runner. */
export type AgentTaskRunStatus =
  | 'queued'
  | 'dispatched'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type AgentTaskMessageKind =
  | 'session'
  | 'text'
  | 'thinking'
  | 'tool_call'
  | 'tool_result'
  | 'error'
  | 'usage'
  | 'result';

export type AgentTaskCommentKind = 'comment' | 'rejection';

export type AgentTaskQuestionStatus = 'open' | 'answered' | 'withdrawn';

export type TaskRunnerStatus = 'online' | 'offline';

/**
 * One directory a project's tasks work in. Directories live on the computer
 * that runs the task; the primary folder is the agent's working directory.
 */
export interface TaskSourceFolder {
  path: string;
  primary: boolean;
}

/** The source folders a project binds to one runner computer. */
export interface TaskSourceFolders {
  device_id: string;
  folders: TaskSourceFolder[];
}

export const MAX_TASK_SOURCE_FOLDERS = 8;
export const MAX_TASK_SOURCE_FOLDER_PATH_LENGTH = 1024;

/**
 * Validate an untrusted folder list. Paths are trimmed and de-duplicated by
 * rejection; one folder must be primary (the first one when none is marked).
 */
export function normalizeTaskSourceFolders(value: unknown): TaskSourceFolder[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_TASK_SOURCE_FOLDERS) {
    return null;
  }
  const folders: TaskSourceFolder[] = [];
  const seen = new Set<string>();
  let primaryIndex = -1;
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const record = entry as { path?: unknown; primary?: unknown };
    if (record.primary !== undefined && typeof record.primary !== 'boolean') return null;
    const path = typeof record.path === 'string' ? record.path.trim() : '';
    if (
      !path ||
      path.length > MAX_TASK_SOURCE_FOLDER_PATH_LENGTH ||
      [...path].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
      seen.has(path)
    ) {
      return null;
    }
    seen.add(path);
    if (record.primary === true) {
      if (primaryIndex !== -1) return null;
      primaryIndex = folders.length;
    }
    folders.push({ path, primary: false });
  }
  if (primaryIndex === -1) primaryIndex = 0;
  folders[primaryIndex]!.primary = true;
  return folders;
}

/** The folder the agent starts in; the marked primary, or the first one. */
export function primaryTaskSourceFolder(
  folders: readonly TaskSourceFolder[],
): TaskSourceFolder | null {
  return folders.find((folder) => folder.primary) ?? folders[0] ?? null;
}

/** Display name of a folder path: its last segment. */
export function taskSourceFolderLabel(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  if (!trimmed) return path;
  const separator = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return separator >= 0 ? trimmed.slice(separator + 1) || trimmed : trimmed;
}

export const AGENT_TASK_STAGES: readonly AgentTaskStage[] = [
  'queued',
  'working',
  'needs_input',
  'review',
  'accepted',
  'canceled',
];

/**
 * Coarse status buckets for task lists, matching how agent and work queues
 * present lifecycle state. Every stage rolls up into exactly one group.
 */
export const AGENT_TASK_STATUS_GROUPS = [
  'queued',
  'in_progress',
  'needs_input',
  'review',
  'closed',
] as const;

export type AgentTaskStatusGroup = (typeof AGENT_TASK_STATUS_GROUPS)[number];

export const AGENT_TASK_STATUS_GROUP_STAGES: Record<
  AgentTaskStatusGroup,
  readonly AgentTaskStage[]
> = {
  queued: ['queued'],
  in_progress: ['working'],
  needs_input: ['needs_input'],
  review: ['review'],
  closed: ['accepted', 'canceled'],
};

export const AGENT_TASK_RUN_STATUSES: readonly AgentTaskRunStatus[] = [
  'queued',
  'dispatched',
  'running',
  'completed',
  'failed',
  'cancelled',
];

export const AGENT_TASK_MESSAGE_KINDS: readonly AgentTaskMessageKind[] = [
  'session',
  'text',
  'thinking',
  'tool_call',
  'tool_result',
  'error',
  'usage',
  'result',
];

export const AGENT_TASK_COMMENT_KINDS: readonly AgentTaskCommentKind[] = ['comment', 'rejection'];

export const AGENT_TASK_ATTACHMENT_IMAGE_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;

export type AgentTaskAttachmentImageMimeType =
  (typeof AGENT_TASK_ATTACHMENT_IMAGE_MIME_TYPES)[number];

export const MAX_AGENT_TASK_ATTACHMENT_IMAGES = 4;
export const MAX_AGENT_TASK_ATTACHMENT_IMAGE_BYTES = 5 * 1024 * 1024;

export function isAgentTaskAttachmentImageMimeType(
  value: string,
): value is AgentTaskAttachmentImageMimeType {
  return (AGENT_TASK_ATTACHMENT_IMAGE_MIME_TYPES as readonly string[]).includes(
    value.toLowerCase(),
  );
}

/** One image file attached to a team comment or a question answer. */
export interface AgentTaskAttachment {
  id: string;
  kind: 'image';
  mime_type: string;
  size_bytes: number;
  filename: string | null;
}

export const AGENT_TASK_QUESTION_STATUSES: readonly AgentTaskQuestionStatus[] = [
  'open',
  'answered',
  'withdrawn',
];

/** Default heartbeat cadence of a task runner. */
export const TASK_RUNNER_HEARTBEAT_INTERVAL_MS = 15_000;

/** A runner whose last heartbeat is older than this is treated as offline. */
export const TASK_RUNNER_LIVENESS_TTL_MS = 90_000;

/** Pending or claimed checks older than this are not reused by a new check request. */
export const TASK_RUNNER_CHECK_STALE_MS = TASK_RUNNER_LIVENESS_TTL_MS;

/** Heartbeat cadence suggested while launch probe work is outstanding. */
export const TASK_RUNNER_CHECK_HEARTBEAT_INTERVAL_MS = 1_000;

/** How long a claimed run stays `dispatched` before it is reclaimed. */
export const AGENT_TASK_LEASE_MS = 60_000;

/**
 * Grace window before a `dispatched` run that the runner reports as not held
 * (via `held_run_ids`) is put back on the queue for redelivery.
 */
export const AGENT_TASK_REDELIVERY_GRACE_MS = 5_000;

/** Attempts before an expired lease fails the run instead of requeueing it. */
export const AGENT_TASK_MAX_ATTEMPTS = 3;

/**
 * How long a requested cancellation waits for the runner's acknowledgement
 * before the server settles the run as canceled on its own.
 */
export const AGENT_TASK_CANCEL_ACK_TIMEOUT_MS = 30_000;

/**
 * How long an active run may outlive its runner's liveness before the server
 * treats the run as lost and hands the task back to the team.
 */
export const AGENT_TASK_RUNNER_OFFLINE_GRACE_MS = 5 * 60_000;

/** Maximum number of streamed messages retained for one run. */
export const AGENT_TASK_MAX_MESSAGES = 4_000;

/** Upper bound for a single long-poll claim request. */
export const AGENT_TASK_CLAIM_WAIT_MAX_MS = 25_000;

export const DEFAULT_TASK_RUNNER_MAX_CONCURRENT_TASKS = 2;

export const MAX_AGENT_TASK_PROMPT_LENGTH = 32_000;
export const MAX_AGENT_TASK_CONTEXT_REFS = 20;
export const MAX_AGENT_TASK_COMMENT_LENGTH = 8_000;
export const MAX_AGENT_TASK_ANSWER_LENGTH = 8_000;
export const MAX_AGENT_TASK_QUESTION_LENGTH = 4_000;
export const MAX_AGENT_TASK_QUEUED_FOLLOW_UPS = 20;

export type AgentTaskContextRefKind = 'session';

export interface AgentTaskContextRef {
  kind: AgentTaskContextRefKind;
  id: string;
  label?: string | null;
}

export interface TaskRunnerModelOption {
  id: string;
  label: string;
  reasoning_efforts: string[];
}

export type TaskRunnerModelSource = 'probe' | 'fallback';

export interface TaskRunnerModelDiscovery {
  source: TaskRunnerModelSource;
  reason: string | null;
}

export interface TaskRunnerCapabilities {
  models: TaskRunnerModelOption[];
  model_discovery: TaskRunnerModelDiscovery;
  /** Whether this runner's agent CLI supports continuing a previous session by id. */
  session_resume?: boolean;
}

export type TaskRunnerCheckStatus = 'pending' | 'running' | 'completed' | 'failed';

export interface TaskRunnerCheckResult {
  checked_command: string;
  agent_version: string | null;
  models: TaskRunnerModelOption[];
  model_source: TaskRunnerModelSource;
  model_reason: string | null;
}

/** An on-demand executable and model-discovery probe, independent of task execution. */
export interface TaskRunnerCheck {
  id: string;
  organization_id: string;
  runner_id: string;
  status: TaskRunnerCheckStatus;
  result: TaskRunnerCheckResult | null;
  error: string | null;
  created_at: number;
  updated_at: number;
  completed_at: number | null;
}

export interface TaskRunner {
  id: string;
  organization_id: string;
  device_id: string;
  device_name: string;
  agent: string;
  agent_version: string | null;
  status: TaskRunnerStatus;
  capabilities: TaskRunnerCapabilities;
  accepting_tasks: boolean;
  launch_profile: TaskRunnerLaunchProfile;
  credential_key_id: string;
  agent_credential_key_id: string | null;
  disconnected_at: number | null;
  max_concurrent_tasks: number;
  wake_seq: number;
  last_seen_at: number;
  created_at: number;
  updated_at: number;
}

/** Runner as the API returns it: persisted row plus liveness and latest probe at read time. */
export interface TaskRunnerView extends TaskRunner {
  online: boolean;
  latest_check: TaskRunnerCheck | null;
}

/** The work item: the team's goal and the stage it is in. */
export interface AgentTask {
  id: string;
  project_id: string;
  prompt: string;
  attachments: AgentTaskAttachment[];
  context_refs: AgentTaskContextRef[];
  source_folders: TaskSourceFolder[];
  stage: AgentTaskStage;
  created_by_type: string;
  created_by_id: string;
  accepted_at: number | null;
  accepted_by_type: string | null;
  accepted_by_id: string | null;
  created_at: number;
  updated_at: number;
}

/** One execution run of a task on a runner. */
export interface AgentTaskRun {
  id: string;
  project_id: string;
  task_id: string;
  runner_id: string;
  agent: string;
  model: string | null;
  reasoning_effort: string | null;
  /** The prompt handed to the agent for this run, including team follow-ups. */
  prompt: string;
  /** Session from the previous run to continue when the runner's agent supports it. */
  resume_agent_session_id: string | null;
  /** Agent session id this run itself reported while executing. */
  agent_session_id: string | null;
  status: AgentTaskRunStatus;
  attempts: number;
  max_attempts: number;
  lease_expires_at: number | null;
  cancel_requested_at: number | null;
  dispatched_at: number | null;
  started_at: number | null;
  completed_at: number | null;
  failure_reason: string | null;
  result: Record<string, unknown> | null;
  created_at: number;
  updated_at: number;
}

/** A claimed run plus the task facts the runner needs to execute it. */
export interface AgentTaskRunClaim extends AgentTaskRun {
  /** Current runner launch settings for this claim only; not persisted on the run. */
  launch_profile: TaskRunnerLaunchProfile;
  context_refs: AgentTaskContextRef[];
  source_folders: TaskSourceFolder[];
  /** Images attached anywhere in the task thread, so the runner can make them readable. */
  attachments: AgentTaskAttachment[];
}

export interface AgentTaskComment {
  id: string;
  task_id: string;
  kind: AgentTaskCommentKind;
  author_type: string;
  author_id: string;
  body: string;
  attachments: AgentTaskAttachment[];
  /** The comment this one replies to; null for top-level comments. */
  reply_to_comment_id: string | null;
  created_at: number;
}

export interface AgentTaskQuestion {
  id: string;
  task_id: string;
  run_id: string | null;
  text: string;
  status: AgentTaskQuestionStatus;
  asked_by_type: string;
  asked_by_id: string;
  asked_at: number;
  answer: string | null;
  answer_attachments: AgentTaskAttachment[];
  answered_by_type: string | null;
  answered_by_id: string | null;
  answered_at: number | null;
}

export interface TaskRunSelection {
  runner_id: string;
  model: string | null;
  reasoning_effort: string | null;
}

/** A follow-up that becomes the next run and a team comment when dispatched. */
export interface AgentTaskQueuedFollowUp {
  id: string;
  task_id: string;
  author_type: string;
  author_id: string;
  body: string;
  attachments: AgentTaskAttachment[];
  selection?: TaskRunSelection;
  created_at: number;
  updated_at: number;
}

export const TASK_ATTENTION_KINDS = ['answer', 'unblock', 'reconnect', 'decide', 'review'] as const;

export type TaskAttentionKind = (typeof TASK_ATTENTION_KINDS)[number];

/** One piece of progress a runtime confirmed it saved. */
export interface TaskAttentionProgress {
  label: string;
  value: string;
}

/**
 * What a person needs to know about a task right now: why it stopped, what was
 * last confirmed saved, and whether continuing carries the previous context.
 * Derived from task state and runner presence, never stored.
 */
export interface TaskAttention {
  id: string;
  kind: TaskAttentionKind;
  since: number;
  headline: string;
  guidance: string | null;
  progress: TaskAttentionProgress[];
  continuesContext: boolean | null;
}

/** The task facts attention depends on. */
export interface TaskAttentionSubject {
  stage: AgentTaskStage;
  updated_at: number;
  latest_run: {
    id: string;
    completed_at: number | null;
    failure_reason: string | null;
    result: Record<string, unknown> | null;
    agent_session_id?: string | null;
    cancel_requested_at?: number | null;
  } | null;
  open_question: { id: string; asked_at: number } | null;
}

/** Runtime facts about the runner a task is bound to. */
export interface TaskRunnerPresence {
  online: boolean;
  last_seen_at: number;
  device_name: string;
  session_resume?: boolean;
}

/** Task as the Workbench and API clients read it: the item, its latest run, open question, queue and attention. */
export interface AgentTaskView extends AgentTask {
  latest_run: AgentTaskRun | null;
  open_question: AgentTaskQuestion | null;
  queued_follow_ups: AgentTaskQueuedFollowUp[];
  attention: TaskAttention | null;
}

export interface AgentTaskMessage {
  id: string;
  task_id: string;
  run_id: string;
  seq: number;
  kind: AgentTaskMessageKind;
  payload: Record<string, unknown>;
  created_at: number;
}

/** One changed file recorded when a run finishes. `path` is relative to the primary folder. */
export interface TaskChangedFile {
  path: string;
  added: number;
  deleted: number;
  binary?: boolean;
  /** The diff was too large to keep inline. */
  oversized?: boolean;
  /** Unified diff against the task's base commit, when small enough to keep. */
  diff?: string;
  /** File-level change for folders without line diffs (including non-Git folders). */
  status?: 'added' | 'modified' | 'deleted';
  /** File size in bytes when the runner reported it. */
  size?: number;
}

/** Workspace changes produced by one completed run. */
export interface TaskChanges {
  cwd: string;
  files: TaskChangedFile[];
  total: number;
  added: number;
  deleted: number;
}

function nonNegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function optionalBoolean(value: unknown): boolean | undefined {
  return value === true ? true : undefined;
}

/** Validate the deliverables payload stored on a completed run result. */
export function parseTaskChanges(value: unknown): TaskChanges | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record['cwd'] !== 'string' || !Array.isArray(record['files'])) return null;
  const files: TaskChangedFile[] = [];
  for (const entry of record['files']) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const file = entry as Record<string, unknown>;
    const path = typeof file['path'] === 'string' ? file['path'].trim() : '';
    if (!path) return null;
    const added = nonNegativeInteger(file['added']);
    const deleted = nonNegativeInteger(file['deleted']);
    if (added === null || deleted === null) return null;
    const binary = optionalBoolean(file['binary']);
    const oversized = optionalBoolean(file['oversized']);
    const diff = typeof file['diff'] === 'string' ? file['diff'] : undefined;
    const rawStatus = file['status'];
    const status =
      rawStatus === 'added' || rawStatus === 'modified' || rawStatus === 'deleted'
        ? rawStatus
        : undefined;
    const size = nonNegativeInteger(file['size']);
    files.push({
      path,
      added,
      deleted,
      ...(binary ? { binary: true } : {}),
      ...(oversized ? { oversized: true } : {}),
      ...(diff !== undefined ? { diff } : {}),
      ...(status ? { status } : {}),
      ...(size !== null ? { size } : {}),
    });
  }
  const declaredTotal = nonNegativeInteger(record['total']);
  const declaredAdded = nonNegativeInteger(record['added']);
  const declaredDeleted = nonNegativeInteger(record['deleted']);
  return {
    cwd: record['cwd'],
    files,
    total: declaredTotal !== null && declaredTotal >= files.length ? declaredTotal : files.length,
    added: declaredAdded ?? files.reduce((sum, file) => sum + file.added, 0),
    deleted: declaredDeleted ?? files.reduce((sum, file) => sum + file.deleted, 0),
  };
}

export interface RegisterTaskRunnerInput {
  organizationId: string;
  deviceId: string;
  deviceName: string;
  agent: string;
  agentVersion: string | null;
  capabilities: TaskRunnerCapabilities;
  credentialKeyId: string;
  agentCredentialKeyId: string | null;
  now: number;
}

export interface FinishTaskRunnerCheckInput {
  organizationId: string;
  runnerId: string;
  checkId: string;
  result: TaskRunnerCheckResult | null;
  error: string | null;
  now: number;
}

export interface CreateAgentTaskInput {
  projectId: string;
  runnerId: string;
  agent: string;
  createdByType: string;
  createdById: string;
  prompt: string;
  attachments?: AgentTaskAttachment[];
  model: string | null;
  reasoningEffort: string | null;
  contextRefs: AgentTaskContextRef[];
  sourceFolders: TaskSourceFolder[];
  now: number;
}

export interface AppendAgentTaskMessageInput {
  seq: number;
  kind: AgentTaskMessageKind;
  payload: Record<string, unknown>;
  now: number;
}

export interface AddAgentTaskCommentInput {
  projectId: string;
  taskId: string;
  kind: AgentTaskCommentKind;
  authorType: string;
  authorId: string;
  body: string;
  attachments?: AgentTaskAttachment[];
  replyToCommentId?: string | null;
  now: number;
}

export interface AddAgentTaskQueuedFollowUpInput {
  projectId: string;
  taskId: string;
  authorType: string;
  authorId: string;
  body: string;
  attachments?: AgentTaskAttachment[];
  selection?: TaskRunSelection;
  now: number;
}

export interface UpdateAgentTaskQueuedFollowUpInput {
  projectId: string;
  taskId: string;
  followUpId: string;
  body: string;
  now: number;
}

/** Turn one queued follow-up into the task's next run and a team comment. */
export interface EnqueueQueuedFollowUpInput {
  projectId: string;
  taskId: string;
  followUpId: string;
  expectedStage: AgentTaskStage;
  comment: {
    kind: AgentTaskCommentKind;
    authorType: string;
    authorId: string;
    body: string;
    attachments?: AgentTaskAttachment[];
  };
  run: {
    runnerId: string;
    agent: string;
    model: string | null;
    reasoningEffort: string | null;
    prompt: string;
    resumeAgentSessionId: string | null;
  };
  now: number;
}

export interface ClaimNextAgentTaskRunInput {
  organizationId: string;
  runnerId: string;
  now: number;
  leaseMs: number;
  /** Runs the runner reports it still holds; dispatched rows outside this set are redelivered. */
  heldRunIds?: readonly string[];
}

export interface EnqueueAgentTaskRunInput {
  projectId: string;
  taskId: string;
  /** The stage the task must be in for the new run to be queued. */
  expectedStage: AgentTaskStage;
  comment: {
    kind: AgentTaskCommentKind;
    authorType: string;
    authorId: string;
    body: string;
    attachments?: AgentTaskAttachment[];
  } | null;
  run: {
    runnerId: string;
    agent: string;
    model: string | null;
    reasoningEffort: string | null;
    prompt: string;
    resumeAgentSessionId: string | null;
  };
  now: number;
}

export interface AnswerAgentTaskQuestionInput {
  projectId: string;
  taskId: string;
  questionId: string;
  answer: string;
  attachments?: AgentTaskAttachment[];
  answeredByType: string;
  answeredById: string;
  run: {
    runnerId: string;
    agent: string;
    model: string | null;
    reasoningEffort: string | null;
    prompt: string;
    resumeAgentSessionId: string | null;
  };
  now: number;
}

export interface AskAgentTaskQuestionInput {
  projectId: string;
  runnerId: string;
  runId: string;
  attempt: number;
  text: string;
  result: Record<string, unknown>;
  now: number;
}

/** Rewrite the stored answer of an existing task question without queueing a run. */
export interface UpdateAgentTaskQuestionAnswerInput {
  projectId: string;
  taskId: string;
  questionId: string;
  answer: string;
  answeredByType: string;
  answeredById: string;
  answeredAt: number;
}

export interface AcceptAgentTaskInput {
  projectId: string;
  taskId: string;
  actorType: string;
  actorId: string;
  comment: string | null;
  now: number;
}

export interface TaskRunnerHeartbeatResult {
  runner: TaskRunner;
  /** Runs of this runner whose cancellation has been requested. */
  cancelRunIds: string[];
  /** One atomically claimed launch check, if this runner has pending probe work. */
  check: TaskRunnerCheck | null;
}

export interface DisconnectTaskRunnersResult {
  newlyDisconnected: TaskRunner[];
  /** Every persisted registration for the device, including earlier disconnections. */
  runners: TaskRunner[];
}

export interface AgentTaskListOptions {
  stages?: readonly AgentTaskStage[];
  createdByUserId?: string;
  limit?: number;
  query?: string;
  cursor?: string;
}

export interface AgentTaskListPage {
  tasks: AgentTask[];
  /** Opaque cursor for the next page; null when this page ends the list. */
  nextCursor: string | null;
}

/**
 * Persistence port for task runners, tasks, runs, comments and questions.
 * Implemented by `@provon/meta-store`; consumed by the API service and tests.
 */
export interface AgentTaskStore {
  listDisabledAgentProviders(organizationId: string): Promise<string[]>;
  setAgentProviderEnabled(organizationId: string, agent: string, enabled: boolean): Promise<void>;
  listTaskSourceFolders(projectId: string): Promise<TaskSourceFolders[]>;
  setTaskSourceFolders(
    projectId: string,
    deviceId: string,
    folders: TaskSourceFolder[],
    now: number,
  ): Promise<TaskSourceFolders>;
  registerRunner(input: RegisterTaskRunnerInput): Promise<TaskRunner>;
  heartbeatRunner(
    organizationId: string,
    runnerId: string,
    now: number,
  ): Promise<TaskRunnerHeartbeatResult | null>;
  markRunnerOffline(organizationId: string, runnerId: string, now: number): Promise<void>;
  getRunner(organizationId: string, runnerId: string): Promise<TaskRunner | null>;
  listRunners(organizationId: string): Promise<TaskRunner[]>;
  updateRunnerAcceptingTasks(
    organizationId: string,
    runnerId: string,
    acceptingTasks: boolean,
    now: number,
  ): Promise<TaskRunner | null>;
  updateRunnerLaunchProfile(
    organizationId: string,
    runnerId: string,
    launchProfile: TaskRunnerLaunchProfile,
    now: number,
  ): Promise<TaskRunner | null>;
  disconnectRunnersForDevice(
    organizationId: string,
    deviceId: string,
    now: number,
  ): Promise<DisconnectTaskRunnersResult>;
  requestRunnerCheck(
    organizationId: string,
    runnerId: string,
    now: number,
  ): Promise<TaskRunnerCheck | null>;
  finishRunnerCheck(input: FinishTaskRunnerCheckInput): Promise<TaskRunnerCheck | null>;
  listLatestRunnerChecks(
    organizationId: string,
    runnerIds: readonly string[],
  ): Promise<TaskRunnerCheck[]>;
  /** Runner lookup scoped to the organization owning a project. */
  getRunnerForProject(projectId: string, runnerId: string): Promise<TaskRunner | null>;
  /** Organization runners available to work on tasks in a project. */
  listRunnersForProject(projectId: string): Promise<TaskRunner[]>;
  /**
   * Bring server-owned task state back in line with time: requeue or fail
   * expired leases, settle cancellations the runner never acknowledged, and
   * hand runs whose runner stayed offline back to the team.
   */
  reconcileProjectTasks(projectId: string, now: number): Promise<void>;
  /** Organization-wide reconciliation used before claiming work across projects. */
  reconcileOrganizationTasks(organizationId: string, now: number): Promise<void>;
  createTask(input: CreateAgentTaskInput): Promise<{ task: AgentTask; run: AgentTaskRun }>;
  getTask(projectId: string, taskId: string): Promise<AgentTask | null>;
  listTasks(projectId: string, options?: AgentTaskListOptions): Promise<AgentTask[]>;
  listTaskPage(projectId: string, options?: AgentTaskListOptions): Promise<AgentTaskListPage>;
  /** The tasks in `taskIds` that belong to the project, in no particular order. */
  listTasksByIds(projectId: string, taskIds: readonly string[]): Promise<AgentTask[]>;
  /** Newest run of each task, in no particular order. */
  listLatestRuns(projectId: string, taskIds: readonly string[]): Promise<AgentTaskRun[]>;
  /** The open question of each task that has one, in no particular order. */
  listOpenQuestions(projectId: string, taskIds: readonly string[]): Promise<AgentTaskQuestion[]>;
  /** Follow-ups queued for each task, oldest first, in no particular task order. */
  listQueuedFollowUpsForTasks(
    projectId: string,
    taskIds: readonly string[],
  ): Promise<AgentTaskQueuedFollowUp[]>;
  listRuns(projectId: string, taskId: string): Promise<AgentTaskRun[]>;
  getRun(projectId: string, runId: string): Promise<AgentTaskRun | null>;
  listComments(projectId: string, taskId: string): Promise<AgentTaskComment[]>;
  listQuestions(projectId: string, taskId: string): Promise<AgentTaskQuestion[]>;
  listQueuedFollowUps(projectId: string, taskId: string): Promise<AgentTaskQueuedFollowUp[]>;
  addComment(input: AddAgentTaskCommentInput): Promise<AgentTaskComment | null>;
  addQueuedFollowUp(
    input: AddAgentTaskQueuedFollowUpInput,
  ): Promise<AgentTaskQueuedFollowUp | null>;
  updateQueuedFollowUp(
    input: UpdateAgentTaskQueuedFollowUpInput,
  ): Promise<AgentTaskQueuedFollowUp | null>;
  removeQueuedFollowUp(projectId: string, taskId: string, followUpId: string): Promise<boolean>;
  acceptTask(
    input: AcceptAgentTaskInput,
  ): Promise<{ task: AgentTask; comment: AgentTaskComment | null } | null>;
  enqueueRun(
    input: EnqueueAgentTaskRunInput,
  ): Promise<{ task: AgentTask; run: AgentTaskRun; comment: AgentTaskComment | null } | null>;
  enqueueQueuedFollowUp(
    input: EnqueueQueuedFollowUpInput,
  ): Promise<{ task: AgentTask; run: AgentTaskRun; comment: AgentTaskComment } | null>;
  answerQuestion(
    input: AnswerAgentTaskQuestionInput,
  ): Promise<{ task: AgentTask; question: AgentTaskQuestion; run: AgentTaskRun } | null>;
  /**
   * Rewrite the stored answer of an existing task question without moving the
   * task stage or queueing a run. Used when a person corrects an automatic
   * answer in the project question ledger.
   */
  updateQuestionAnswer(
    input: UpdateAgentTaskQuestionAnswerInput,
  ): Promise<AgentTaskQuestion | null>;
  /**
   * Reclaims expired leases of this runner, then atomically moves the oldest
   * queued run of the runner to `dispatched` when the runner has capacity.
   */
  claimNextRun(input: ClaimNextAgentTaskRunInput): Promise<AgentTaskRunClaim | null>;
  markRunRunning(
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
    now: number,
  ): Promise<AgentTaskRun | null>;
  appendMessages(
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
    messages: readonly AppendAgentTaskMessageInput[],
  ): Promise<number>;
  listMessages(
    projectId: string,
    runId: string,
    options?: { afterSeq?: number; limit?: number },
  ): Promise<AgentTaskMessage[]>;
  /** Latest messages of every run in the task, oldest first, for the continuous timeline. */
  listTaskMessages(
    projectId: string,
    taskId: string,
    options?: { limit?: number; kinds?: readonly AgentTaskMessageKind[] },
  ): Promise<AgentTaskMessage[]>;
  completeRun(
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
    result: Record<string, unknown>,
    now: number,
  ): Promise<AgentTaskRun | null>;
  failRun(
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
    failureReason: string,
    errorMessage: string,
    now: number,
    checkpoint?: Record<string, unknown>,
  ): Promise<AgentTaskRun | null>;
  askRunQuestion(
    input: AskAgentTaskQuestionInput,
  ): Promise<{ run: AgentTaskRun; question: AgentTaskQuestion; task: AgentTask } | null>;
  cancelRunAck(
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
    now: number,
    checkpoint?: Record<string, unknown>,
  ): Promise<AgentTaskRun | null>;
  requestTaskCancel(
    projectId: string,
    taskId: string,
    now: number,
  ): Promise<{ task: AgentTask; run: AgentTaskRun | null } | null>;
}

export function isAgentTaskStage(value: unknown): value is AgentTaskStage {
  return typeof value === 'string' && (AGENT_TASK_STAGES as readonly string[]).includes(value);
}

export function isAgentTaskStatusGroup(value: unknown): value is AgentTaskStatusGroup {
  return (
    typeof value === 'string' && (AGENT_TASK_STATUS_GROUPS as readonly string[]).includes(value)
  );
}

/** The coarse status group a task stage rolls up into. */
export function agentTaskStatusGroup(stage: AgentTaskStage): AgentTaskStatusGroup {
  switch (stage) {
    case 'queued':
      return 'queued';
    case 'working':
      return 'in_progress';
    case 'needs_input':
      return 'needs_input';
    case 'review':
      return 'review';
    case 'accepted':
    case 'canceled':
      return 'closed';
  }
}

/**
 * Order tasks by what needs the team first: tasks blocked on input, then
 * review, live work, queued work, and finally closed tasks. This keeps an old
 * review request from sinking below freshly closed tasks in paginated lists.
 */
export function agentTaskListRank(stage: AgentTaskStage): number {
  switch (stage) {
    case 'needs_input':
      return 0;
    case 'review':
      return 1;
    case 'working':
      return 2;
    case 'queued':
      return 3;
    case 'accepted':
    case 'canceled':
      return 4;
  }
}

export interface AgentTaskListCursor {
  rank: number;
  updatedAt: number;
  id: string;
}

export function encodeAgentTaskListCursor(cursor: AgentTaskListCursor): string {
  return `${cursor.rank}.${cursor.updatedAt}.${cursor.id}`;
}

export function decodeAgentTaskListCursor(value: string): AgentTaskListCursor | null {
  const match = /^(\d+)\.(\d+)\.([A-Za-z0-9_-]+)$/.exec(value.trim());
  if (!match) return null;
  const rank = Number(match[1]);
  const updatedAt = Number(match[2]);
  if (!Number.isSafeInteger(rank) || !Number.isSafeInteger(updatedAt)) return null;
  return { rank, updatedAt, id: match[3]! };
}

export function isAgentTaskRunStatus(value: unknown): value is AgentTaskRunStatus {
  return (
    typeof value === 'string' && (AGENT_TASK_RUN_STATUSES as readonly string[]).includes(value)
  );
}

export function isAgentTaskMessageKind(value: unknown): value is AgentTaskMessageKind {
  return (
    typeof value === 'string' && (AGENT_TASK_MESSAGE_KINDS as readonly string[]).includes(value)
  );
}

export function isAgentTaskCommentKind(value: unknown): value is AgentTaskCommentKind {
  return (
    typeof value === 'string' && (AGENT_TASK_COMMENT_KINDS as readonly string[]).includes(value)
  );
}

export function isAgentTaskTerminalRunStatus(status: AgentTaskRunStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled';
}

export function isAgentTaskActiveRunStatus(status: AgentTaskRunStatus): boolean {
  return status === 'dispatched' || status === 'running';
}

/** Closed tasks take no further runs. */
export function isAgentTaskClosed(stage: AgentTaskStage): boolean {
  return stage === 'accepted' || stage === 'canceled';
}

/** Whether the runner still counts as online at `now`. */
export function isTaskRunnerOnline(runner: TaskRunner, now: number): boolean {
  return (
    runner.status === 'online' &&
    runner.disconnected_at === null &&
    now - runner.last_seen_at <= TASK_RUNNER_LIVENESS_TTL_MS
  );
}

export function taskRunnerView(
  runner: TaskRunner,
  now: number,
  latestCheck: TaskRunnerCheck | null = null,
): TaskRunnerView {
  return {
    ...runner,
    online: isTaskRunnerOnline(runner, now),
    latest_check: latestCheck,
  };
}

export function canReuseTaskRunnerCheck(check: TaskRunnerCheck, now: number): boolean {
  return (
    (check.status === 'pending' || check.status === 'running') &&
    now - check.updated_at <= TASK_RUNNER_CHECK_STALE_MS
  );
}

/** Normalize untrusted context-ref input; returns an empty list for invalid shapes. */
export function normalizeAgentTaskContextRefs(value: unknown): AgentTaskContextRef[] {
  if (!Array.isArray(value)) return [];
  const refs: AgentTaskContextRef[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const record = entry as { kind?: unknown; id?: unknown; label?: unknown };
    const kind = record.kind === 'session' ? record.kind : null;
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    if (!kind || !id) continue;
    const key = `${kind}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const label =
      typeof record.label === 'string' && record.label.trim() ? record.label.trim() : null;
    refs.push({ kind, id, ...(label ? { label } : {}) });
    if (refs.length >= MAX_AGENT_TASK_CONTEXT_REFS) break;
  }
  return refs;
}

/**
 * Validate the model / reasoning-effort selection against the runner's reported
 * capabilities. Returns an error message, or null when the selection is valid.
 */
export function validateAgentTaskSelection(
  runner: TaskRunner,
  selection: { model: string | null; reasoningEffort: string | null },
): string | null {
  if (!selection.model) {
    if (selection.reasoningEffort) return 'reasoning_effort requires a model.';
    return null;
  }
  const model = runner.capabilities.models.find((option) => option.id === selection.model);
  if (!model) return `Model ${selection.model} is not offered by runner ${runner.id}.`;
  if (selection.reasoningEffort && !model.reasoning_efforts.includes(selection.reasoningEffort)) {
    return `Reasoning effort ${selection.reasoningEffort} is not supported by model ${selection.model}.`;
  }
  return null;
}

/** Whether the run can be claimed by the runner right now. */
export function canClaimAgentTaskRun(input: {
  run: AgentTaskRun;
  runner: TaskRunner;
  activeRunCount: number;
  now: number;
}): boolean {
  const { run, runner, activeRunCount, now } = input;
  if (run.status !== 'queued') return false;
  if (run.runner_id !== runner.id) return false;
  if (!runner.accepting_tasks) return false;
  if (!isTaskRunnerOnline(runner, now)) return false;
  return activeRunCount < runner.max_concurrent_tasks;
}

/** Transition a queued run into `dispatched` and consume one attempt. */
export function applyAgentTaskRunClaim(
  run: AgentTaskRun,
  now: number,
  leaseMs: number,
): AgentTaskRun {
  return {
    ...run,
    status: 'dispatched',
    attempts: run.attempts + 1,
    dispatched_at: now,
    lease_expires_at: now + leaseMs,
    updated_at: now,
  };
}

/**
 * Decide what an expired `dispatched` lease becomes: back to `queued` while
 * attempts remain, otherwise `failed` with `lease_expired`. Returns null when
 * the run does not need reclaiming.
 */
export function reclaimExpiredAgentTaskRun(run: AgentTaskRun, now: number): AgentTaskRun | null {
  if (run.status !== 'dispatched') return null;
  if (run.lease_expires_at === null || run.lease_expires_at > now) return null;
  if (run.attempts >= run.max_attempts) {
    return {
      ...run,
      status: 'failed',
      failure_reason: 'lease_expired',
      lease_expires_at: null,
      completed_at: now,
      updated_at: now,
    };
  }
  return {
    ...run,
    status: 'queued',
    lease_expires_at: null,
    dispatched_at: null,
    updated_at: now,
  };
}

export function applyAgentTaskRunStart(run: AgentTaskRun, now: number): AgentTaskRun {
  return {
    ...run,
    status: 'running',
    started_at: now,
    lease_expires_at: null,
    updated_at: now,
  };
}

export function applyAgentTaskRunComplete(
  run: AgentTaskRun,
  now: number,
  result: Record<string, unknown>,
): AgentTaskRun {
  return {
    ...run,
    status: 'completed',
    agent_session_id: agentSessionIdFromResult(result) ?? run.agent_session_id,
    result,
    lease_expires_at: null,
    cancel_requested_at: null,
    completed_at: now,
    updated_at: now,
  };
}

export function applyAgentTaskRunFailure(
  run: AgentTaskRun,
  now: number,
  failureReason: string,
  errorMessage: string,
  checkpoint: Record<string, unknown> = {},
): AgentTaskRun {
  const previousError =
    typeof run.result?.['error'] === 'string' ? (run.result['error'] as string) : null;
  return {
    ...run,
    status: 'failed',
    failure_reason: failureReason,
    agent_session_id: agentSessionIdFromResult(checkpoint) ?? run.agent_session_id,
    result: { ...(run.result ?? {}), ...checkpoint, error: errorMessage ?? previousError },
    lease_expires_at: null,
    cancel_requested_at: null,
    completed_at: now,
    updated_at: now,
  };
}

export function applyAgentTaskRunCancelAck(
  run: AgentTaskRun,
  now: number,
  checkpoint: Record<string, unknown> = {},
): AgentTaskRun {
  return {
    ...run,
    status: 'cancelled',
    agent_session_id: agentSessionIdFromResult(checkpoint) ?? run.agent_session_id,
    result:
      Object.keys(checkpoint).length > 0 ? { ...(run.result ?? {}), ...checkpoint } : run.result,
    lease_expires_at: null,
    completed_at: now,
    updated_at: now,
  };
}

/**
 * User-requested cancellation for one run. Queued runs cancel immediately;
 * in-flight runs record the request and wait for the runner's acknowledgement.
 */
export function applyAgentTaskRunCancelRequest(run: AgentTaskRun, now: number): AgentTaskRun {
  if (run.status === 'queued') {
    return {
      ...run,
      status: 'cancelled',
      cancel_requested_at: now,
      completed_at: now,
      updated_at: now,
    };
  }
  if (isAgentTaskTerminalRunStatus(run.status)) return run;
  if (run.cancel_requested_at !== null) return run;
  return { ...run, cancel_requested_at: now, updated_at: now };
}

/** A run was claimed (dispatched): the team's work is now in progress. */
export function applyAgentTaskRunDispatched(task: AgentTask, now: number): AgentTask {
  return { ...task, stage: 'working', updated_at: now };
}

export function applyAgentTaskRunStarted(task: AgentTask, now: number): AgentTask {
  return { ...task, stage: 'working', updated_at: now };
}

/** A run finished normally: the result waits for a team member to accept it. */
export function applyAgentTaskRunCompleted(task: AgentTask, now: number): AgentTask {
  return { ...task, stage: 'review', updated_at: now };
}

/** A run failed after its attempts: the team decides whether to retry or cancel. */
export function applyAgentTaskRunFailed(task: AgentTask, now: number): AgentTask {
  return { ...task, stage: 'needs_input', updated_at: now };
}

export function applyAgentTaskRunCancelled(task: AgentTask, now: number): AgentTask {
  return { ...task, stage: 'canceled', updated_at: now };
}

/** The agent asked the team a question: the task waits on their answer. */
export function applyAgentTaskQuestionAsked(task: AgentTask, now: number): AgentTask {
  return { ...task, stage: 'needs_input', updated_at: now };
}

/** The run is queued and waits for its runner: the team's work is not in progress yet. */
export function applyAgentTaskRunQueued(task: AgentTask, now: number): AgentTask {
  return { ...task, stage: 'queued', updated_at: now };
}

/** The team accepted a finished task. Returns null when the task is not in review. */
export function applyAgentTaskAccepted(
  task: AgentTask,
  actorType: string,
  actorId: string,
  now: number,
): AgentTask | null {
  if (task.stage !== 'review') return null;
  return {
    ...task,
    stage: 'accepted',
    accepted_at: now,
    accepted_by_type: actorType,
    accepted_by_id: actorId,
    updated_at: now,
  };
}

/** Closing the task: no further runs are queued. Idempotent on closed tasks. */
export function applyAgentTaskCanceled(task: AgentTask, now: number): AgentTask {
  if (isAgentTaskClosed(task.stage)) return task;
  return { ...task, stage: 'canceled', updated_at: now };
}

/** A new run was queued for the task; any previous acceptance no longer holds. */
export function applyAgentTaskEnqueued(task: AgentTask, now: number): AgentTask {
  return {
    ...task,
    stage: 'queued',
    accepted_at: null,
    accepted_by_type: null,
    accepted_by_id: null,
    updated_at: now,
  };
}

function attachmentPromptNote(attachments: readonly AgentTaskAttachment[]): string {
  if (attachments.length === 0) return '';
  const names = attachments.map((attachment) => attachment.filename?.trim() || 'image');
  return `[attached ${attachments.length === 1 ? 'image' : 'images'}: ${names.join(', ')}]`;
}

function promptLine(
  label: string,
  text: string,
  attachments: readonly AgentTaskAttachment[],
): string {
  const note = attachmentPromptNote(attachments);
  return `- ${label}: ${[text, note].filter(Boolean).join(' ')}`;
}

function commentPromptLine(comment: AgentTaskComment): string {
  const label = comment.kind === 'rejection' ? 'Requested changes' : 'Team comment';
  return promptLine(label, comment.body.trim(), comment.attachments);
}

export interface AgentTaskRunContinuation {
  /** `resume` restarts work after a failure; `follow_up` builds on a settled run. */
  kind: 'resume' | 'follow_up';
  progress: readonly TaskAttentionProgress[];
  /** The run starts a fresh session with task context in the prompt. */
  contextRestarted?: boolean;
}

/**
 * Prompt for one run: the task's goal, the team inputs the previous run did not
 * receive yet, and how this run continues the existing workspace. Inputs
 * delivered to an earlier run are not repeated, so long threads do not grow
 * the prompt without bound or replay stale feedback.
 */
export function buildAgentTaskRunPrompt(input: {
  prompt: string;
  comments: readonly AgentTaskComment[];
  questions: readonly AgentTaskQuestion[];
  /** Timestamp of the previous run; inputs before it were already delivered. */
  deliveredBefore?: number | null;
  pendingComment?: AgentTaskComment | null;
  pendingAnsweredQuestion?: AgentTaskQuestion | null;
  continuation?: AgentTaskRunContinuation | null;
  handoffReplies?: readonly { at: number; agent: string; text: string }[];
}): string {
  const since = input.deliveredBefore ?? null;
  const entries: { at: number; order: number; line: string }[] = [];
  const seenComments = new Set<string>();
  let order = 0;
  const addComment = (comment: AgentTaskComment) => {
    if (seenComments.has(comment.id)) return;
    const pending = input.pendingComment?.id === comment.id;
    if (since !== null && !pending && comment.created_at < since) return;
    if (input.handoffReplies && pending) return;
    seenComments.add(comment.id);
    const body = comment.body.trim();
    if (!body && comment.attachments.length === 0) return;
    entries.push({
      at: comment.created_at,
      order: order++,
      line: commentPromptLine(comment),
    });
  };
  for (const comment of input.comments) addComment(comment);
  if (input.pendingComment) addComment(input.pendingComment);

  const addQuestion = (question: AgentTaskQuestion, pending: boolean) => {
    const includeQuestion = since === null || question.asked_at >= since || pending;
    const includeAnswer =
      question.status === 'answered' &&
      (since === null ||
        pending ||
        (question.answered_at !== null && question.answered_at >= since));
    if (includeQuestion) {
      const text = question.text.trim();
      if (text) {
        entries.push({ at: question.asked_at, order: order++, line: `- Question: ${text}` });
      }
    }
    const answer = question.answer?.trim() ?? '';
    if (includeAnswer && (answer || question.answer_attachments.length > 0)) {
      entries.push({
        at: question.answered_at ?? question.asked_at,
        order: order++,
        line: promptLine('Team answer', answer, question.answer_attachments),
      });
    }
  };
  for (const question of input.questions) {
    if (input.pendingAnsweredQuestion?.id === question.id) continue;
    addQuestion(question, false);
  }
  if (input.pendingAnsweredQuestion && !input.handoffReplies) {
    addQuestion(input.pendingAnsweredQuestion, true);
  }

  for (const reply of input.handoffReplies ?? []) {
    entries.push({ at: reply.at, order: order++, line: `- ${reply.agent} reply: ${reply.text}` });
  }

  const sections: string[] = [];
  const base = input.prompt.trim();
  if (base) sections.push(base);
  if (entries.length > 0) {
    entries.sort((left, right) => left.at - right.at || left.order - right.order);
    const lines = entries.map((entry) => entry.line);
    sections.push(
      input.handoffReplies
        ? `Context from earlier runs (oldest first). Treat it as history; the current request follows below.\n${boundedTaskHistory(lines)}`
        : `Follow-up from the team (oldest first):\n${lines.join('\n')}`,
    );
  }
  if (input.continuation) {
    const { kind, progress, contextRestarted } = input.continuation;
    const lines =
      kind === 'resume'
        ? [
            'This continues an interrupted task. Inspect the existing workspace and preserve completed work.',
          ]
        : [
            'This continues the same task in the existing workspace. Build on the work already there.',
          ];
    if (progress.length > 0) {
      lines.push(
        `Last confirmed progress: ${progress.map((entry) => `${entry.label} ${entry.value}`).join(', ')}.`,
      );
    }
    if (kind === 'resume') {
      lines.push('Verify the result of any previous external write before repeating it.');
    }
    if (contextRestarted) {
      lines.push('You are starting a new agent session. Use the task context provided here.');
    }
    sections.push(`Continuation:\n${lines.map((line) => `- ${line}`).join('\n')}`);
  }
  if (input.handoffReplies) {
    const question = input.pendingAnsweredQuestion;
    const comment = input.pendingComment;
    const current = question
      ? [
          promptLine('Question', question.text, []),
          promptLine('Team answer', question.answer ?? '', question.answer_attachments),
        ].join('\n')
      : comment
        ? commentPromptLine(comment)
        : 'Continue the existing task.';
    sections.push(`Current request:\n${current}`);
  }
  return sections.join('\n\n');
}

/** Keep whole recent entries where possible; the task goal and current input sit outside this budget. */
function boundedTaskHistory(lines: readonly string[]): string {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const omission = '[Some earlier context was omitted.]';
  let remaining = 24_000 - omission.length - 1;
  const selected: string[] = [];
  let omitted = false;
  for (const line of [...lines].reverse()) {
    const bytes = encoder.encode(line);
    if (bytes.length + 1 > remaining) {
      omitted = true;
      if (selected.length === 0) {
        selected.push(
          `${decoder.decode(bytes.subarray(0, remaining - 4)).replace(/\uFFFD$/u, '')}…`,
        );
        break;
      }
      continue;
    }
    selected.push(line);
    remaining -= bytes.length + 1;
  }
  return [...(omitted ? [omission] : []), ...selected.reverse()].join('\n');
}

/** The agent session id a run reported, preferring its structured column over legacy result payloads. */
export function agentTaskRunAgentSessionId(
  run: Pick<AgentTaskRun, 'agent_session_id' | 'result'> | null,
): string | null {
  if (!run) return null;
  return run.agent_session_id ?? agentSessionIdFromResult(run.result);
}

function agentSessionIdFromResult(
  result: Record<string, unknown> | null | undefined,
): string | null {
  const value = result?.['agent_session_id'];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
