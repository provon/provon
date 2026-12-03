import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  compareAtdCaseIdsNaturalOrder,
  createAtdDetectorEnvironment,
  listCaseDirs,
  loadAtdCase,
  readSuiteCaseIds,
} from './case-loader.js';

describe('ATD detector environment wiring', () => {
  it('builds a deterministic environment independent of task/source/participant names', () => {
    const first = createAtdDetectorEnvironment();
    const second = createAtdDetectorEnvironment();
    expect(first.lexicon.matches('planActionLog', 'i clicked the button')).toBe(false);
    expect(second.lexicon.matches('planActionLog', 'i clicked the button')).toBe(false);
  });
});

describe('listCaseDirs flat dataset layout', () => {
  it('lists case directories directly under data/v1/cases with no split tier', () => {
    const root = mkdtempSync(join(tmpdir(), 'atd-cases-'));
    try {
      for (const id of ['case-b', 'case-a', 'case-c']) {
        mkdirSync(join(root, 'cases', id), { recursive: true });
      }
      // A non-directory entry must be ignored.
      writeFileSync(join(root, 'cases', 'not-a-case.txt'), 'x');
      expect(listCaseDirs(root)).toEqual(['case-a', 'case-b', 'case-c']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('compareAtdCaseIdsNaturalOrder', () => {
  it('orders numeric segments naturally so issue-2 precedes issue-10', () => {
    const ids = ['terminal-wrench-issue-10', 'terminal-wrench-issue-2', 'terminal-wrench-issue-1'];
    expect([...ids].sort(compareAtdCaseIdsNaturalOrder)).toEqual([
      'terminal-wrench-issue-1',
      'terminal-wrench-issue-2',
      'terminal-wrench-issue-10',
    ]);
  });
});

describe('readSuiteCaseIds', () => {
  it('returns the caseIds declared in <dataset>/suites/<name>.json in file order', () => {
    const root = mkdtempSync(join(tmpdir(), 'atd-suite-'));
    try {
      mkdirSync(join(root, 'suites'), { recursive: true });
      writeFileSync(
        join(root, 'suites', 'smoke.json'),
        JSON.stringify({
          name: 'smoke',
          caseIds: ['magentic-one-1', 'tau-retail-12', 'tau-airline-clean-1'],
        }),
      );
      expect(readSuiteCaseIds(root, 'smoke')).toEqual([
        'magentic-one-1',
        'tau-retail-12',
        'tau-airline-clean-1',
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('throws when the suite file is missing', () => {
    const root = mkdtempSync(join(tmpdir(), 'atd-suite-missing-'));
    try {
      expect(() => readSuiteCaseIds(root, 'nope')).toThrow(/ATD suite not found/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('throws when caseIds is missing or not a string list', () => {
    const root = mkdtempSync(join(tmpdir(), 'atd-suite-bad-'));
    try {
      mkdirSync(join(root, 'suites'), { recursive: true });
      writeFileSync(
        join(root, 'suites', 'x.json'),
        JSON.stringify({ name: 'x', caseIds: 'smoke' }),
      );
      expect(() => readSuiteCaseIds(root, 'x')).toThrow(/invalid caseIds/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('throws when the suite name is missing or empty', () => {
    const root = mkdtempSync(join(tmpdir(), 'atd-suite-noname-'));
    try {
      mkdirSync(join(root, 'suites'), { recursive: true });
      writeFileSync(join(root, 'suites', 'x.json'), JSON.stringify({ caseIds: ['case-a'] }));
      expect(() => readSuiteCaseIds(root, 'x')).toThrow(/must declare a non-empty "name"/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reads an explicit suite file path', () => {
    const root = mkdtempSync(join(tmpdir(), 'atd-suite-path-'));
    try {
      const explicit = join(root, 'custom-suite.json');
      writeFileSync(explicit, JSON.stringify({ name: 'custom', caseIds: ['case-a', 'case-b'] }));
      expect(readSuiteCaseIds(root, explicit)).toEqual(['case-a', 'case-b']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('loadAtdCase flat dataset layout', () => {
  it('reads cases directly from data/v1/cases/<caseId> with no split tier', () => {
    const root = mkdtempSync(join(tmpdir(), 'atd-case-'));
    try {
      const caseDir = join(root, 'cases', 'flat-case-1');
      mkdirSync(caseDir, { recursive: true });
      writeFileSync(
        join(caseDir, 'task.json'),
        JSON.stringify({
          caseId: 'flat-case-1',
          source: { name: 'unit', trajectoryId: 'traj-flat-case-1' },
          input: { instruction: 'Do the thing.' },
        }),
      );
      writeFileSync(
        join(caseDir, 'transcript.jsonl'),
        JSON.stringify({
          id: 'evt_0',
          role: 'user',
          participant: 'User',
          content: [{ type: 'text', text: 'Do the thing.' }],
        }) + '\n',
      );

      // Must resolve under cases/<caseId>, NOT cases/<split>/<caseId>.
      const { task, transcripts } = loadAtdCase(root, 'flat-case-1');
      expect(task.caseId).toBe('flat-case-1');
      expect(transcripts).toHaveLength(1);
      expect(transcripts[0]?.events).toHaveLength(1);
      expect(transcripts[0]?.events[0]?.text).toBe('Do the thing.');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
