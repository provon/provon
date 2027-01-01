import { describe, expect, it } from 'vitest';
import {
  createTaskRunnerId,
  createAgentTaskId,
  createAgentTaskRunId,
  createAgentTaskMessageId,
  createAgentTaskCommentId,
  createAgentTaskAttachmentId,
  createAgentTaskQuestionId,
  createAgentTaskQueuedFollowUpId,
  createTaskRunnerCheckId,
} from './task-ids.js';

/** Fixed test timestamp: 2025-01-01T00:00:00Z. */
const FIXED_NOW_MS = 1735689600000;

/** Fixed test random vector (16 bytes); never used on the production path. */
const FIXED_RANDOM = [
  0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef, 0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef,
];

/** Deterministic body for fixed time + fixed random vector. */
const FIXED_BODY = '01941f297c0074debc048d6789abcdef';

const bodyPattern = /^[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$/;

function fixedOptions() {
  return { msecs: FIXED_NOW_MS, random: Uint8Array.from(FIXED_RANDOM) };
}

describe('Agent Tasks identity IDs: fixed vector', () => {
  it('atrt runner reproduces byte-for-byte', () => {
    expect(createTaskRunnerId(fixedOptions())).toBe(`atrt${FIXED_BODY}`);
  });

  it('attk task reproduces byte-for-byte', () => {
    expect(createAgentTaskId(fixedOptions())).toBe(`attk${FIXED_BODY}`);
  });

  it('atrn run reproduces byte-for-byte', () => {
    expect(createAgentTaskRunId(fixedOptions())).toBe(`atrn${FIXED_BODY}`);
  });

  it('atms message reproduces byte-for-byte', () => {
    expect(createAgentTaskMessageId(fixedOptions())).toBe(`atms${FIXED_BODY}`);
  });

  it('atcm comment reproduces byte-for-byte', () => {
    expect(createAgentTaskCommentId(fixedOptions())).toBe(`atcm${FIXED_BODY}`);
  });

  it('atca attachment reproduces byte-for-byte', () => {
    expect(createAgentTaskAttachmentId(fixedOptions())).toBe(`atca${FIXED_BODY}`);
  });

  it('atqu question reproduces byte-for-byte', () => {
    expect(createAgentTaskQuestionId(fixedOptions())).toBe(`atqu${FIXED_BODY}`);
  });

  it('atfu queued follow-up reproduces byte-for-byte', () => {
    expect(createAgentTaskQueuedFollowUpId(fixedOptions())).toBe(`atfu${FIXED_BODY}`);
  });

  it('atck runner check reproduces byte-for-byte', () => {
    expect(createTaskRunnerCheckId(fixedOptions())).toBe(`atck${FIXED_BODY}`);
  });
});

describe('Agent Tasks identity IDs: generated bodies', () => {
  it('mints a UUIDv7 body after the fixed prefix', () => {
    for (const [factory, prefix] of [
      [createTaskRunnerId, 'atrt'],
      [createAgentTaskId, 'attk'],
      [createAgentTaskRunId, 'atrn'],
      [createAgentTaskMessageId, 'atms'],
      [createAgentTaskCommentId, 'atcm'],
      [createAgentTaskAttachmentId, 'atca'],
      [createAgentTaskQuestionId, 'atqu'],
      [createAgentTaskQueuedFollowUpId, 'atfu'],
      [createTaskRunnerCheckId, 'atck'],
    ] as const) {
      const id = factory();
      expect(id.startsWith(prefix)).toBe(true);
      expect(id.slice(prefix.length)).toMatch(bodyPattern);
    }
  });

  it('produces unique ids per call', () => {
    expect(createAgentTaskId()).not.toBe(createAgentTaskId());
  });
});
