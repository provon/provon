/**
 * Playground domain identity factories: random IDs for comparison canvases,
 * agent columns, execution records, and execution events.
 *
 * Each id is a fixed four-letter prefix plus a hyphen-free UUIDv7 hex body
 * rendered by the `uuid` package. Production callers omit the options; tests
 * pass uuid `Version7Options` (`msecs` + `random`) to reproduce a body. This
 * module exports only named business factories and no generic prefix
 * assembler.
 */
import { v7, type Version7Options } from 'uuid';

/** Frozen prefix table per entity; new entities may only be appended here. */
const PLAYGROUND_ID_PREFIX = {
  playground: 'pgcn',
  agent: 'pgag',
  execution: 'pgex',
  executionEvent: 'pgev',
} as const;

/** Build a prefix plus a 32-character hyphen-free v7 hex body. */
function mintPrefixed(prefix: string, options?: Version7Options): string {
  return `${prefix}${v7(options).replace(/-/g, '')}`;
}

/** Comparison canvas ID: `pgcn` prefix. */
export function createPlaygroundId(options?: Version7Options): string {
  return mintPrefixed(PLAYGROUND_ID_PREFIX.playground, options);
}

/** Agent column ID: `pgag` prefix. */
export function createPlaygroundAgentId(options?: Version7Options): string {
  return mintPrefixed(PLAYGROUND_ID_PREFIX.agent, options);
}

/** Execution record ID: `pgex` prefix. */
export function createAgentExecutionId(options?: Version7Options): string {
  return mintPrefixed(PLAYGROUND_ID_PREFIX.execution, options);
}

/** Execution event ID: `pgev` prefix. */
export function createAgentExecutionEventId(options?: Version7Options): string {
  return mintPrefixed(PLAYGROUND_ID_PREFIX.executionEvent, options);
}
