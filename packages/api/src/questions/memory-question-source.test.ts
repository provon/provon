import { describe, expect, it, vi } from 'vitest';
import {
  memoryFingerprint,
  type MemoryListFilter,
  type MemoryRecord,
  type MemoryStore,
} from '@provon/memory';
import { createQuestion, type Question } from '@provon/questions/questions';
import { MemoryService } from '../memory/memory-service.js';
import { answerMemoryStatement, createQuestionMemorySource } from './memory-question-source.js';
import { buildQuestionAnswerUserPrompt } from './question-model.js';

const ORG = 'org_1';
const PROJECT = 'p1';

function memoryStore(): MemoryStore & { rows: MemoryRecord[] } {
  const rows: MemoryRecord[] = [];
  return {
    rows,
    async insertMemory(record) {
      rows.push(structuredClone(record));
      return structuredClone(record);
    },
    async getMemory(orgId, id) {
      const row = rows.find((candidate) => candidate.orgId === orgId && candidate.id === id);
      return row ? structuredClone(row) : null;
    },
    async findByFingerprint(orgId, fingerprint, scope) {
      const row = rows.find(
        (candidate) =>
          candidate.orgId === orgId &&
          candidate.fingerprint === fingerprint &&
          candidate.visibility === scope.visibility &&
          (scope.visibility === 'org' || candidate.projectId === (scope.projectId ?? null)),
      );
      return row ? structuredClone(row) : null;
    },
    async listMemories(orgId, filter: MemoryListFilter = {}) {
      const scope = filter.status ?? 'active';
      return rows
        .filter((row) => row.orgId === orgId)
        .filter((row) => scope === 'all' || row.status === scope)
        .filter((row) =>
          filter.projectId === undefined
            ? true
            : row.visibility === 'org' || row.projectId === filter.projectId,
        )
        .filter((row) => {
          const q = filter.query?.toLowerCase();
          if (!q) return true;
          return `${row.content} ${row.topics.join(' ')}`.toLowerCase().includes(q);
        })
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, filter.limit ?? 100)
        .map((row) => structuredClone(row));
    },
    async updateMemory(orgId, id, patch) {
      const index = rows.findIndex((candidate) => candidate.orgId === orgId && candidate.id === id);
      if (index < 0) return null;
      const row = rows[index]!;
      const next: MemoryRecord = {
        ...row,
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.visibility !== undefined ? { visibility: patch.visibility } : {}),
        ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
        ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
        ...(patch.content !== undefined ? { content: patch.content } : {}),
        ...(patch.topics !== undefined ? { topics: [...patch.topics] } : {}),
        ...(patch.citations !== undefined ? { citations: structuredClone(patch.citations) } : {}),
        ...(patch.fingerprint !== undefined ? { fingerprint: patch.fingerprint } : {}),
        updatedAt: patch.updatedAt,
      };
      rows[index] = next;
      return structuredClone(next);
    },
    async deleteMemory(orgId, id) {
      const index = rows.findIndex((candidate) => candidate.orgId === orgId && candidate.id === id);
      if (index < 0) return false;
      rows.splice(index, 1);
      return true;
    },
  };
}

function projectOrganizations() {
  return { resolveOrganizationId: vi.fn(async () => ORG) };
}

function questionWith(promptText: string): Question {
  return createQuestion({
    id: 'qu_1',
    projectId: PROJECT,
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
  it('records a person answer as a cited project memory in the organization', async () => {
    const store = memoryStore();
    const organizations = projectOrganizations();
    const source = createQuestionMemorySource(new MemoryService(store), organizations);
    await source.rememberAnswer({
      projectId: PROJECT,
      question: questionWith('Which package manager should CI use?'),
      answer: { items: [], text: 'pnpm' },
      now: 10,
    });
    expect(organizations.resolveOrganizationId).toHaveBeenCalledWith(PROJECT);
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]).toMatchObject({
      orgId: ORG,
      projectId: PROJECT,
      visibility: 'project',
    });
    expect(store.rows[0]!.content).toContain('the team answered: pnpm');
    expect(store.rows[0]!.citations).toEqual([
      {
        conversationId: 'question:qu_1',
        evidenceRef: 'qu_1',
        excerpt: 'pnpm',
      },
    ]);
  });

  it('does not persist an answer that contains a secret', async () => {
    const store = memoryStore();
    const source = createQuestionMemorySource(new MemoryService(store), projectOrganizations());
    await source.rememberAnswer({
      projectId: PROJECT,
      question: questionWith('Which deploy token should I use?'),
      answer: { items: [], text: 'Use ghp_abcdefghijklmnopqrstuvwxyz0123456789' },
      now: 10,
    });
    expect(store.rows).toHaveLength(0);
  });
});

describe('question memory recall', () => {
  it('recalls organization-visible and project memories while excluding other projects', async () => {
    const base = {
      status: 'active' as const,
      pinned: false,
      topics: [],
      citations: [],
      createdAt: 1,
      updatedAt: 1,
    };
    const store = memoryStore();
    store.rows.push(
      {
        ...base,
        id: 'mmem_org',
        orgId: ORG,
        projectId: null,
        visibility: 'org',
        content: 'Always use pnpm for installs.',
        fingerprint: memoryFingerprint('Always use pnpm for installs.'),
      },
      {
        ...base,
        id: 'mmem_p1',
        orgId: ORG,
        projectId: PROJECT,
        visibility: 'project',
        content: 'pnpm runs in project one.',
        fingerprint: memoryFingerprint('pnpm runs in project one.'),
      },
      {
        ...base,
        id: 'mmem_p2',
        orgId: ORG,
        projectId: 'p2',
        visibility: 'project',
        content: 'pnpm runs in project two.',
        fingerprint: memoryFingerprint('pnpm runs in project two.'),
      },
      {
        ...base,
        id: 'mmem_other_org',
        orgId: 'org_2',
        projectId: null,
        visibility: 'org',
        content: 'pnpm runs in another org.',
        fingerprint: memoryFingerprint('pnpm runs in another org.'),
      },
    );
    const organizations = projectOrganizations();
    const source = createQuestionMemorySource(new MemoryService(store), organizations);

    const evidence = await source.recall(PROJECT, 'pnpm');

    expect(organizations.resolveOrganizationId).toHaveBeenCalledWith(PROJECT);
    const refs = evidence.map((entry) => entry.ref);
    expect(refs).toEqual(expect.arrayContaining(['mmem_org', 'mmem_p1']));
    expect(refs).not.toContain('mmem_p2');
    expect(refs).not.toContain('mmem_other_org');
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
    expect(prompt).toContain('(kind=memory, ref=mmem_1, confidence=0.9)');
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
