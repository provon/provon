/**
 * Agent Tasks domain identity factories: random IDs for registered agent
 * runners, tasks, task runs, task messages, task comments, task questions,
 * queued follow-ups, and runner launch checks.
 *
 * Each id is a fixed four-letter prefix plus a hyphen-free UUIDv7 hex body
 * rendered by the `uuid` package. Production callers omit the options; tests
 * pass uuid `Version7Options` (`msecs` + `random`) to reproduce a body.
 */
import { v7, type Version7Options } from 'uuid';

/** Frozen prefix table per entity; new entities may only be appended here. */
const AGENT_TASK_ID_PREFIX = {
  runner: 'atrt',
  task: 'attk',
  run: 'atrn',
  message: 'atms',
  comment: 'atcm',
  attachment: 'atca',
  question: 'atqu',
  queuedFollowUp: 'atfu',
  check: 'atck',
} as const;

function mintPrefixed(prefix: string, options?: Version7Options): string {
  return `${prefix}${v7(options).replace(/-/g, '')}`;
}

/** Task runner ID: `atrt` prefix. */
export function createTaskRunnerId(options?: Version7Options): string {
  return mintPrefixed(AGENT_TASK_ID_PREFIX.runner, options);
}

/** Agent task ID: `attk` prefix. */
export function createAgentTaskId(options?: Version7Options): string {
  return mintPrefixed(AGENT_TASK_ID_PREFIX.task, options);
}

/** Agent task run ID: `atrn` prefix. */
export function createAgentTaskRunId(options?: Version7Options): string {
  return mintPrefixed(AGENT_TASK_ID_PREFIX.run, options);
}

/** Agent task message ID: `atms` prefix. */
export function createAgentTaskMessageId(options?: Version7Options): string {
  return mintPrefixed(AGENT_TASK_ID_PREFIX.message, options);
}

/** Agent task comment ID: `atcm` prefix. */
export function createAgentTaskCommentId(options?: Version7Options): string {
  return mintPrefixed(AGENT_TASK_ID_PREFIX.comment, options);
}

/** Agent task attachment ID: `atca` prefix. */
export function createAgentTaskAttachmentId(options?: Version7Options): string {
  return mintPrefixed(AGENT_TASK_ID_PREFIX.attachment, options);
}

/** Agent task question ID: `atqu` prefix. */
export function createAgentTaskQuestionId(options?: Version7Options): string {
  return mintPrefixed(AGENT_TASK_ID_PREFIX.question, options);
}

/** Agent task queued follow-up ID: `atfu` prefix. */
export function createAgentTaskQueuedFollowUpId(options?: Version7Options): string {
  return mintPrefixed(AGENT_TASK_ID_PREFIX.queuedFollowUp, options);
}

/** Task runner launch check ID: `atck` prefix. */
export function createTaskRunnerCheckId(options?: Version7Options): string {
  return mintPrefixed(AGENT_TASK_ID_PREFIX.check, options);
}
