/**
 * Agent Tasks domain identity factories: random IDs for registered agent
 * runners, tasks, task runs, task messages, task comments and task questions.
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
  question: 'atqu',
  watch: 'atwt',
  watchEvent: 'atev',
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

/** Agent task question ID: `atqu` prefix. */
export function createAgentTaskQuestionId(options?: Version7Options): string {
  return mintPrefixed(AGENT_TASK_ID_PREFIX.question, options);
}

/** Agent task watch ID: `atwt` prefix. */
export function createAgentTaskWatchId(options?: Version7Options): string {
  return mintPrefixed(AGENT_TASK_ID_PREFIX.watch, options);
}

/** Agent task watch event decision ID: `atev` prefix. */
export function createAgentTaskWatchEventId(options?: Version7Options): string {
  return mintPrefixed(AGENT_TASK_ID_PREFIX.watchEvent, options);
}
