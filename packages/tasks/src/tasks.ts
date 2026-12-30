/**
 * Agent Tasks domain model.
 *
 * An AgentTask is a team work item: its goal, the team's comments and answers,
 * and the stage it is in. Each execution attempt is an AgentTaskRun claimed by
 * a task runner; one task can accumulate several runs over its life (a question
 * answer, requested changes, or a retry).
 *
 * A TaskRunner is a registration for one coding agent on one device in one
 * project. A single `provon runner` process can serve several registrations.
 * Runs are bound to the runner chosen when the task is created, so work for an
 * offline machine waits in the queue until that machine comes back.
 */

/** What the team needs to know about a task right now. */
export type AgentTaskStage =
  | 'planned'
  | 'working'
  | 'waiting'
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
  'planned',
  'working',
  'waiting',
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
  queued: ['planned', 'waiting'],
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

/** How long a claimed run stays `dispatched` before it is reclaimed. */
export const AGENT_TASK_LEASE_MS = 60_000;

/**
 * Grace window before a `dispatched` run that the runner reports as not held
 * (via `held_run_ids`) is put back on the queue for redelivery.
 */
export const AGENT_TASK_REDELIVERY_GRACE_MS = 5_000;

/** Attempts before an expired lease fails the run instead of requeueing it. */
export const AGENT_TASK_MAX_ATTEMPTS = 3;

/** Maximum number of streamed messages retained for one run. */
export const AGENT_TASK_MAX_MESSAGES = 4_000;

/** Upper bound for a single long-poll claim request. */
export const AGENT_TASK_CLAIM_WAIT_MAX_MS = 25_000;

export const DEFAULT_TASK_RUNNER_MAX_CONCURRENT_TASKS = 1;

export const MAX_AGENT_TASK_PROMPT_LENGTH = 32_000;
export const MAX_AGENT_TASK_CONTEXT_REFS = 20;
export const MAX_AGENT_TASK_COMMENT_LENGTH = 8_000;
export const MAX_AGENT_TASK_ANSWER_LENGTH = 8_000;
export const MAX_AGENT_TASK_QUESTION_LENGTH = 4_000;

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

export interface TaskRunnerCapabilities {
  models: TaskRunnerModelOption[];
  /** Whether this runner's agent CLI supports continuing a previous session by id. */
  session_resume?: boolean;
}

export interface TaskRunner {
  id: string;
  project_id: string;
  device_id: string;
  device_name: string;
  agent: string;
  agent_version: string | null;
  status: TaskRunnerStatus;
  capabilities: TaskRunnerCapabilities;
  max_concurrent_tasks: number;
  wake_seq: number;
  last_seen_at: number;
  created_at: number;
  updated_at: number;
}

/** Runner as the API returns it: persisted row plus liveness computed at read time. */
export interface TaskRunnerView extends TaskRunner {
  online: boolean;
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
  /** What a waiting task waits on, one line; cleared as soon as work resumes. */
  wait_note: string | null;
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

/** Task as the Workbench and API clients read it: the item plus its current run and open question. */
export interface AgentTaskView extends AgentTask {
  latest_run: AgentTaskRun | null;
  open_question: AgentTaskQuestion | null;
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
    files.push({
      path,
      added,
      deleted,
      ...(binary ? { binary: true } : {}),
      ...(oversized ? { oversized: true } : {}),
      ...(diff !== undefined ? { diff } : {}),
    });
  }
  return {
    cwd: record['cwd'],
    files,
    total: files.length,
    added: files.reduce((sum, file) => sum + file.added, 0),
    deleted: files.reduce((sum, file) => sum + file.deleted, 0),
  };
}

export interface RegisterTaskRunnerInput {
  projectId: string;
  deviceId: string;
  deviceName: string;
  agent: string;
  agentVersion: string | null;
  capabilities: TaskRunnerCapabilities;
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
  /** `waiting` when the bound runner is offline; otherwise `planned`. */
  stage: 'planned' | 'waiting';
  waitNote: string | null;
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

export interface ClaimNextAgentTaskRunInput {
  projectId: string;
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
  nextStage: 'planned' | 'waiting';
  waitNote: string | null;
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
  nextStage: 'planned' | 'waiting';
  waitNote: string | null;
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
}

/**
 * Persistence port for task runners, tasks, runs, comments and questions.
 * Implemented by `@provon/meta-store`; consumed by the API service and tests.
 */
export interface AgentTaskStore {
  listTaskSourceFolders(projectId: string): Promise<TaskSourceFolders[]>;
  setTaskSourceFolders(
    projectId: string,
    deviceId: string,
    folders: TaskSourceFolder[],
    now: number,
  ): Promise<TaskSourceFolders>;
  registerRunner(input: RegisterTaskRunnerInput): Promise<TaskRunner>;
  heartbeatRunner(
    projectId: string,
    runnerId: string,
    now: number,
  ): Promise<TaskRunnerHeartbeatResult | null>;
  markRunnerOffline(projectId: string, runnerId: string, now: number): Promise<void>;
  getRunner(projectId: string, runnerId: string): Promise<TaskRunner | null>;
  listRunners(projectId: string): Promise<TaskRunner[]>;
  createTask(input: CreateAgentTaskInput): Promise<{ task: AgentTask; run: AgentTaskRun }>;
  getTask(projectId: string, taskId: string): Promise<AgentTask | null>;
  listTasks(
    projectId: string,
    options?: { stages?: readonly AgentTaskStage[]; createdByUserId?: string; limit?: number },
  ): Promise<AgentTask[]>;
  /** The tasks in `taskIds` that belong to the project, in no particular order. */
  listTasksByIds(projectId: string, taskIds: readonly string[]): Promise<AgentTask[]>;
  /** Newest run of each task, in no particular order. */
  listLatestRuns(projectId: string, taskIds: readonly string[]): Promise<AgentTaskRun[]>;
  /** The open question of each task that has one, in no particular order. */
  listOpenQuestions(projectId: string, taskIds: readonly string[]): Promise<AgentTaskQuestion[]>;
  listRuns(projectId: string, taskId: string): Promise<AgentTaskRun[]>;
  getRun(projectId: string, runId: string): Promise<AgentTaskRun | null>;
  listComments(projectId: string, taskId: string): Promise<AgentTaskComment[]>;
  listQuestions(projectId: string, taskId: string): Promise<AgentTaskQuestion[]>;
  addComment(input: AddAgentTaskCommentInput): Promise<AgentTaskComment | null>;
  acceptTask(
    input: AcceptAgentTaskInput,
  ): Promise<{ task: AgentTask; comment: AgentTaskComment | null } | null>;
  enqueueRun(
    input: EnqueueAgentTaskRunInput,
  ): Promise<{ task: AgentTask; run: AgentTaskRun; comment: AgentTaskComment | null } | null>;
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
    now: number,
  ): Promise<AgentTaskRun | null>;
  appendMessages(
    projectId: string,
    runnerId: string,
    runId: string,
    messages: readonly AppendAgentTaskMessageInput[],
  ): Promise<number>;
  listMessages(
    projectId: string,
    runId: string,
    options?: { afterSeq?: number; limit?: number },
  ): Promise<AgentTaskMessage[]>;
  completeRun(
    projectId: string,
    runnerId: string,
    runId: string,
    result: Record<string, unknown>,
    now: number,
  ): Promise<AgentTaskRun | null>;
  failRun(
    projectId: string,
    runnerId: string,
    runId: string,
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
    case 'planned':
    case 'waiting':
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
  return runner.status === 'online' && now - runner.last_seen_at <= TASK_RUNNER_LIVENESS_TTL_MS;
}

export function taskRunnerView(runner: TaskRunner, now: number): TaskRunnerView {
  return { ...runner, online: isTaskRunnerOnline(runner, now) };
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
  if (!isTaskRunnerOnline(runner, now)) return false;
  return activeRunCount < runner.max_concurrent_tasks;
}

/** Transition a queued run into `dispatched`, consuming one attempt. */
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
  return { ...task, stage: 'working', wait_note: null, updated_at: now };
}

export function applyAgentTaskRunStarted(task: AgentTask, now: number): AgentTask {
  return { ...task, stage: 'working', wait_note: null, updated_at: now };
}

/** A run finished normally: the result waits for a team member to accept it. */
export function applyAgentTaskRunCompleted(task: AgentTask, now: number): AgentTask {
  return { ...task, stage: 'review', wait_note: null, updated_at: now };
}

/** A run failed after its attempts: the team decides whether to retry or cancel. */
export function applyAgentTaskRunFailed(task: AgentTask, now: number): AgentTask {
  return { ...task, stage: 'needs_input', wait_note: null, updated_at: now };
}

export function applyAgentTaskRunCancelled(task: AgentTask, now: number): AgentTask {
  return { ...task, stage: 'canceled', wait_note: null, updated_at: now };
}

/** The agent asked the team a question: the task waits on their answer. */
export function applyAgentTaskQuestionAsked(task: AgentTask, now: number): AgentTask {
  return { ...task, stage: 'needs_input', wait_note: null, updated_at: now };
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
    wait_note: null,
    accepted_at: now,
    accepted_by_type: actorType,
    accepted_by_id: actorId,
    updated_at: now,
  };
}

/** Closing the task: no further runs are queued. Idempotent on closed tasks. */
export function applyAgentTaskCanceled(task: AgentTask, now: number): AgentTask {
  if (isAgentTaskClosed(task.stage)) return task;
  return { ...task, stage: 'canceled', wait_note: null, updated_at: now };
}

/** A new run was queued for the task: planned when the runner is online, waiting otherwise. */
export function applyAgentTaskEnqueued(
  task: AgentTask,
  input: { waitNote: string | null; now: number },
): AgentTask {
  return {
    ...task,
    stage: input.waitNote === null ? 'planned' : 'waiting',
    wait_note: input.waitNote,
    updated_at: input.now,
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

/**
 * Prompt for one run: the task's goal plus everything the team has added since
 * the task started (comments, questions, answers, requested changes), oldest first.
 */
export function buildAgentTaskRunPrompt(input: {
  prompt: string;
  comments: readonly AgentTaskComment[];
  questions: readonly AgentTaskQuestion[];
}): string {
  const entries: { at: number; order: number; line: string }[] = [];
  let order = 0;
  for (const comment of input.comments) {
    const label = comment.kind === 'rejection' ? 'Requested changes' : 'Team comment';
    const body = comment.body.trim();
    if (!body && comment.attachments.length === 0) continue;
    entries.push({
      at: comment.created_at,
      order: order++,
      line: promptLine(label, body, comment.attachments),
    });
  }
  for (const question of input.questions) {
    const text = question.text.trim();
    if (text) {
      entries.push({ at: question.asked_at, order: order++, line: `- Question: ${text}` });
    }
    const answer = question.answer?.trim() ?? '';
    if (question.status === 'answered' && (answer || question.answer_attachments.length > 0)) {
      entries.push({
        at: question.answered_at ?? question.asked_at,
        order: order++,
        line: promptLine('Team answer', answer, question.answer_attachments),
      });
    }
  }
  if (entries.length === 0) return input.prompt;
  entries.sort((left, right) => left.at - right.at || left.order - right.order);
  const followUps = `Follow-up from the team (oldest first):\n${entries
    .map((entry) => entry.line)
    .join('\n')}`;
  const base = input.prompt.trim() ? input.prompt : '';
  return base ? `${base}\n\n${followUps}` : followUps;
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
