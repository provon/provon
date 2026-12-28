/**
 * Questions domain identity factories.
 *
 * Each id is a fixed four-letter prefix plus a hyphen-free UUIDv7 hex body
 * rendered by the `uuid` package. Production callers omit the options; tests
 * pass uuid `Version7Options` (`msecs` + `random`) to reproduce a body.
 */
import { v7, type Version7Options } from 'uuid';

/** Frozen prefix table per entity; new entities may only be appended here. */
const QUESTION_ID_PREFIX = {
  question: 'qnqu',
  answer: 'qnas',
} as const;

function mintPrefixed(prefix: string, options?: Version7Options): string {
  return `${prefix}${v7(options).replace(/-/g, '')}`;
}

/** Project question id: `qnqu` prefix. */
export function createQuestionId(options?: Version7Options): string {
  return mintPrefixed(QUESTION_ID_PREFIX.question, options);
}

/** Question answer history row id: `qnas` prefix. */
export function createQuestionAnswerId(options?: Version7Options): string {
  return mintPrefixed(QUESTION_ID_PREFIX.answer, options);
}
