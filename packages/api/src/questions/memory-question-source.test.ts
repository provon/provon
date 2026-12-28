import { describe, expect, it } from 'vitest';
import type { MemoryRecord, MemoryStore } from '@provon/memory';
import { createQuestion, type Question } from '@provon/questions/questions';
import { MemoryService } from '../memory/memory-service.js';
import {
  answerMemoryStatement,
  createQuestionMemorySource,
  inferQuestionAnswerMemoryKind,
} from './memory-question-source.js';
import { buildQuestionAnswerUserPrompt } from './question-model.js';

function memoryStore(): MemoryStore & { rows: MemoryRecord[] } {
  const rows: MemoryRecord[] = [];
  return {
    rows,
    async insertMemory(record) {
      rows.push(structuredClone(record));
      return structuredClone(record);
    },
    async getMemory(_projectId, id) {
      const row = rows.find((candidate) => candidate.id === id);
      return row ? structuredClone(row) : null;
    },
    async findByFingerprint(_projectId, fingerprint) {
      const row = rows.find((candidate) => candidate.fingerprint === fingerprint);
      return row ? structuredClone(row) : null;
    },
    async listMemories() {
      return rows.map((row) => structuredClone(row));
    },
    async updateMemory(_projectId, id, patch) {
      const index = rows.findIndex((candidate) => candidate.id === id);
      if (index < 0) return null;
      const next = { ...rows[index]!, ...patch };
      if (next.title === null) delete next.title;
      rows[index] = next as MemoryRecord;
      return structuredClone(rows[index]!);
    },
    async deleteMemory(_projectId, id) {
      const index = rows.findIndex((candidate) => candidate.id === id);
      if (index < 0) return false;
      rows.splice(index, 1);
      return true;
    },
  };
}

function questionWith(promptText: string): Question {
  return createQuestion({
    id: 'qu_1',
    projectId: 'p1',
    origin: 'task',
    originRef: {},
    externalKey: null,
    prompt: { items: [{ text: promptText, options: [], multi_select: false }] },
    context: null,
    askedByType: 'runner',
    askedById: 'runner-1',
    askedAt: 1,
    escalationReason: null,
    escalationDetail: null,
  });
}

describe('question answer memory write-back', () => {
  it('records a person answer as a cited project memory', async () => {
    const store = memoryStore();
    const source = createQuestionMemorySource(new MemoryService(store));
    await source.rememberAnswer({
      projectId: 'p1',
      question: questionWith('Which package manager should CI use?'),
      answer: { items: [], text: 'pnpm' },
      now: 10,
    });
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]!.content).toContain('the team answered: pnpm');
  });

  it('does not persist an answer that contains a secret', async () => {
    const store = memoryStore();
    const source = createQuestionMemorySource(new MemoryService(store));
    await source.rememberAnswer({
      projectId: 'p1',
      question: questionWith('Which deploy token should I use?'),
      answer: { items: [], text: 'Use ghp_abcdefghijklmnopqrstuvwxyz0123456789' },
      now: 10,
    });
    expect(store.rows).toHaveLength(0);
  });
});

describe('answer memory learning', () => {
  it('builds a bounded, one-line statement from the question and answer', () => {
    const statement = answerMemoryStatement('Which package manager does this project use?', 'pnpm');
    expect(statement).toBe(
      'When asked "Which package manager does this project use?", the team answered: pnpm',
    );
    expect(answerMemoryStatement('', 'pnpm')).toBe('');
    expect(answerMemoryStatement('Which?', 'x'.repeat(1_200)).length).toBeLessThanOrEqual(1_000);
  });

  it('classifies answers into the memory kind vocabulary', () => {
    expect(inferQuestionAnswerMemoryKind('Do you prefer tabs or spaces?', 'spaces')).toBe(
      'user_preference',
    );
    expect(
      inferQuestionAnswerMemoryKind('Which architecture should the new service use?', 'REST'),
    ).toBe('architecture_decision');
    expect(inferQuestionAnswerMemoryKind('How do I run the test suite?', 'pnpm test')).toBe(
      'workflow',
    );
    expect(inferQuestionAnswerMemoryKind('Which Node version is required?', '22')).toBe(
      'environment_fact',
    );
    expect(
      inferQuestionAnswerMemoryKind('Which commit message prefix should we use?', 'feat:'),
    ).toBe('project_convention');
  });
});

describe('question answer prompt', () => {
  it('lists questions with options and labels the evidence as data', () => {
    const prompt = buildQuestionAnswerUserPrompt({
      prompt: {
        items: [
          {
            text: 'Which package manager does this project use?',
            header: 'Package manager',
            options: [{ label: 'pnpm' }, { label: 'npm', description: 'Bundled with Node' }],
            multi_select: false,
          },
        ],
      },
      context: 'Setting up CI.',
      evidence: [
        {
          kind: 'memory',
          ref: 'mmem_1',
          excerpt: 'Always use pnpm for this repository.',
          label: 'project_convention',
          confidence: 0.9,
        },
      ],
    });
    expect(prompt).toContain('Context from the asking agent:\nSetting up CI.');
    expect(prompt).toContain('[0] Which package manager does this project use?');
    expect(prompt).toContain('options (copy a label verbatim into "selected"):');
    expect(prompt).toContain('1) label: pnpm');
    expect(prompt).toContain('2) label: npm (description: Bundled with Node)');
    expect(prompt).toContain('multiSelect: false');
    expect(prompt).toContain('(kind=memory, label=project_convention, ref=mmem_1, confidence=0.9)');
    expect(prompt).toContain('Always use pnpm for this repository.');
  });

  it('states when evidence is empty', () => {
    const prompt = buildQuestionAnswerUserPrompt({
      prompt: { items: [{ text: 'Free text?', options: [], multi_select: false }] },
      context: null,
      evidence: [],
    });
    expect(prompt).toContain('Project evidence:\n(none)');
    expect(prompt).toContain('free-text (no options)');
  });
});
