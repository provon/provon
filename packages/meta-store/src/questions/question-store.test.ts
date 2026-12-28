import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createClient, type Client } from '@libsql/client';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createQuestion,
  taskQuestionExternalKey,
  type Question,
  type QuestionAnswer,
} from '@provon/questions/questions';
import { createMetaDb } from '../db/meta-db.js';
import { DrizzleQuestionStore } from './question-store.js';

const projectId = 'project-1';
const MIGRATIONS_FOLDER = join(dirname(fileURLToPath(import.meta.url)), '../../drizzle');

let client: Client;
let dbPath: string;
let store: DrizzleQuestionStore;

beforeEach(async () => {
  dbPath = join(tmpdir(), `provon-question-store-${randomUUID()}.db`);
  client = createClient({ url: `file:${dbPath}` });
  await migrate(createMetaDb(client), { migrationsFolder: MIGRATIONS_FOLDER });
  await client.executeMultiple(
    `INSERT INTO organizations (id, slug, name, created_at, updated_at)
     VALUES ('org-1', 'org-1', 'Org', 1, 1);
     INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
     VALUES ('project-1', 'org-1', 'project-1', 'Project', 1, 1);`,
  );
  store = new DrizzleQuestionStore(createMetaDb(client) as never);
});

afterEach(() => {
  client.close();
  rmSync(dbPath, { force: true });
});

function question(id = 'qnqu-1', askedAt = 100): Question {
  return createQuestion({
    id,
    projectId,
    origin: 'task',
    originRef: { task_id: 'attk-1', task_question_id: id, run_id: 'atrn-1' },
    externalKey: taskQuestionExternalKey(id),
    prompt: {
      items: [
        {
          text: 'Which package manager?',
          options: [{ label: 'pnpm' }, { label: 'npm' }],
          multi_select: false,
        },
      ],
    },
    context: 'Update the build pipeline.',
    askedByType: 'runner',
    askedById: 'atrt-1',
    askedAt,
    escalationReason: 'no_evidence',
    escalationDetail: null,
  });
}

const pnpmAnswer: QuestionAnswer = {
  items: [{ index: 0, selected: ['pnpm'], text: null }],
  text: 'pnpm',
};

describe('DrizzleQuestionStore', () => {
  it('inserts, reads by id and finds by external key', async () => {
    const inserted = await store.insertQuestion(question());
    expect(inserted).toMatchObject({
      id: 'qnqu-1',
      status: 'open',
      escalation_reason: 'no_evidence',
    });

    expect(await store.getQuestion(projectId, 'qnqu-1')).toEqual(inserted);
    expect(
      await store.getQuestionByExternalKey(projectId, taskQuestionExternalKey('qnqu-1')),
    ).toEqual(inserted);
    expect(await store.getQuestion(projectId, 'missing')).toBeNull();
  });

  it('returns the existing row when a concurrent insert reuses the external key', async () => {
    const first = await store.insertQuestion(question('qnqu-1', 100));
    const duplicate: Question = {
      ...question('qnqu-2', 200),
      external_key: taskQuestionExternalKey('qnqu-1'),
    };
    const second = await store.insertQuestion(duplicate);
    expect(second).toEqual(first);
    expect((await store.listQuestions(projectId)).map((entry) => entry.id)).toEqual(['qnqu-1']);
  });

  it('lists newest first and filters by status and origin', async () => {
    await store.insertQuestion(question('qnqu-1', 100));
    await store.insertQuestion(question('qnqu-2', 200));
    await store.recordAnswer({
      projectId,
      questionId: 'qnqu-1',
      answer: pnpmAnswer,
      mode: 'auto',
      evidence: [{ kind: 'memory', ref: 'mmem-1', excerpt: 'Use pnpm.' }],
      confidence: 0.9,
      answeredByType: 'provon',
      answeredById: 'answers',
      now: 150,
    });

    const all = await store.listQuestions(projectId);
    expect(all.map((entry) => entry.id)).toEqual(['qnqu-2', 'qnqu-1']);
    expect((await store.listQuestions(projectId, { status: 'open' })).map((e) => e.id)).toEqual([
      'qnqu-2',
    ]);
    expect((await store.listQuestions(projectId, { status: 'answered' })).map((e) => e.id)).toEqual(
      ['qnqu-1'],
    );
    expect(await store.listQuestions(projectId, { origin: 'ask_tool' })).toEqual([]);
  });

  it('records an answer and supersedes a previous answer on override', async () => {
    await store.insertQuestion(question());
    const answered = await store.recordAnswer({
      projectId,
      questionId: 'qnqu-1',
      answer: pnpmAnswer,
      mode: 'auto',
      evidence: [{ kind: 'memory', ref: 'mmem-1', excerpt: 'Use pnpm.' }],
      confidence: 0.9,
      answeredByType: 'provon',
      answeredById: 'answers',
      now: 200,
    });
    expect(answered).toMatchObject({
      status: 'answered',
      answer_mode: 'auto',
      answer_confidence: 0.9,
      escalation_reason: null,
      answered_by_type: 'provon',
    });

    const overridden = await store.recordAnswer({
      projectId,
      questionId: 'qnqu-1',
      answer: { items: [{ index: 0, selected: ['npm'], text: null }], text: 'npm' },
      mode: 'human',
      evidence: [],
      confidence: null,
      answeredByType: 'user',
      answeredById: 'user-1',
      now: 300,
    });
    expect(overridden).toMatchObject({
      status: 'answered',
      answer_mode: 'human',
      answered_by_type: 'user',
      answered_by_id: 'user-1',
    });
    const history = await client.execute({
      sql: 'SELECT mode, superseded FROM question_answers WHERE project_id = ? AND question_id = ? ORDER BY answered_at',
      args: [projectId, 'qnqu-1'],
    });
    expect(history.rows.map((row) => [row['mode'], Number(row['superseded'])])).toEqual([
      ['auto', 1],
      ['human', 0],
    ]);
  });

  it('withdraws a question and refuses later answers', async () => {
    await store.insertQuestion(question());
    const withdrawn = await store.withdrawQuestion(projectId, 'qnqu-1', 400);
    expect(withdrawn?.status).toBe('withdrawn');
    expect(
      await store.recordAnswer({
        projectId,
        questionId: 'qnqu-1',
        answer: pnpmAnswer,
        mode: 'human',
        evidence: [],
        confidence: null,
        answeredByType: 'user',
        answeredById: 'user-1',
        now: 500,
      }),
    ).toBeNull();
  });

  it('returns null for a missing question', async () => {
    expect(await store.withdrawQuestion(projectId, 'missing', 1)).toBeNull();
    expect(
      await store.recordAnswer({
        projectId,
        questionId: 'missing',
        answer: pnpmAnswer,
        mode: 'human',
        evidence: [],
        confidence: null,
        answeredByType: 'user',
        answeredById: 'user-1',
        now: 1,
      }),
    ).toBeNull();
  });
});
