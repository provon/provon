import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient, type Client } from '@libsql/client';
import { createMetaDb } from '@provon/meta-store/db/meta-db';
import { DrizzleTaskStore } from '@provon/meta-store/tasks/task-store';
import { createApiHostRouteModules } from './route-modules.js';
import type { ApiHostResources } from './resources.js';
import type { CreateApiHostAssemblyOptions } from './options.js';

const sqlClients: Client[] = [];

afterEach(() => {
  for (const client of sqlClients.splice(0)) client.close();
});

async function applyMetaStoreSchema(client: Client): Promise<void> {
  const resolvedModule = await import.meta.resolve('@provon/meta-store/db/meta-db');
  const packageRoot = dirname(dirname(dirname(fileURLToPath(resolvedModule))));
  const migrationsDir = join(packageRoot, 'drizzle');
  const migrationFiles = readdirSync(migrationsDir, { encoding: 'utf8' })
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort();
  for (const migrationFile of migrationFiles) {
    const statements = readFileSync(join(migrationsDir, migrationFile), 'utf8')
      .split('--> statement-breakpoint')
      .map((statement) => statement.trim())
      .filter(Boolean);
    for (const statement of statements) await client.execute(statement);
  }
  await client.executeMultiple(`
    INSERT INTO organizations (id, slug, name, kind, created_at, updated_at)
    VALUES ('org-1', 'org-1', 'Org', 'standard', 1, 1);
    INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
    VALUES ('project-1', 'org-1', 'project-1', 'Project', 1, 1);
  `);
}

function resources(overrides: Partial<ApiHostResources> = {}): ApiHostResources {
  return {
    gatewayManagement: {},
    observability: { dashboardQueryService: undefined },
    analysisStores: {},
    ...overrides,
  } as unknown as ApiHostResources;
}

function options(
  overrides: Partial<CreateApiHostAssemblyOptions> = {},
): CreateApiHostAssemblyOptions {
  return { ...overrides } as CreateApiHostAssemblyOptions;
}

describe('MCP route exposure gate', () => {
  it('mounts management/proxy modules by default when dependencies exist', () => {
    const modules = createApiHostRouteModules(
      options({ mcpToolGateway: {} as never }),
      resources({ mcpManagementService: {} as never }),
    );
    expect(modules.mcpManagement).toBeDefined();
    expect(modules.mcpProxy).toBeDefined();
  });

  it('omits the management API when includeMcpManagement is false', () => {
    const modules = createApiHostRouteModules(
      options({ includeMcpManagement: false }),
      resources({ mcpManagementService: {} as never }),
    );
    expect(modules.mcpManagement).toBeUndefined();
  });

  it('omits the proxy ingress when includeMcpProxy is false', () => {
    const modules = createApiHostRouteModules(
      options({ includeMcpProxy: false, mcpToolGateway: {} as never }),
      resources(),
    );
    expect(modules.mcpProxy).toBeUndefined();
  });

  it('injects the trace-backed eval history reader when evidence is available', () => {
    const conversationEvidenceQueryService = {
      conversationActivity: vi.fn(),
      conversationTrajectoryEvidence: vi.fn(),
    };
    const modules = createApiHostRouteModules(
      options(),
      resources({
        gatewayManagement: {
          gatewayToolCheckPolicySource: { get: vi.fn() },
        } as never,
        observability: { conversationEvidenceQueryService } as never,
      }),
    );
    expect(modules.guard?.toolCallPre?.historyReader).toBeDefined();
  });

  it('keeps guard delta-only when no conversation evidence service exists', () => {
    const modules = createApiHostRouteModules(
      options(),
      resources({
        gatewayManagement: {
          gatewayToolCheckPolicySource: { get: vi.fn() },
        } as never,
        observability: {},
      }),
    );
    expect(modules.guard?.toolCallPre?.historyReader).toBeUndefined();
  });
});

describe('task organization session services', () => {
  it('provides credential revocation to device disconnection routes', () => {
    const projectApiKeys = { revokeAgentDevice: vi.fn() };
    const modules = createApiHostRouteModules(
      options(),
      resources({
        analysisStores: { taskStore: {} as never },
        platformServices: { projectApiKeys } as never,
        cookieSessionAuthResolver: {} as never,
      }),
    );

    expect(modules.tasks?.sessionServices?.projectApiKeys).toBe(projectApiKeys);
  });
});

describe('task question ledger bridge', () => {
  it('resumes a task when its open question is answered from the project ledger', async () => {
    const client = createClient({ url: 'file::memory:' });
    sqlClients.push(client);
    await applyMetaStoreSchema(client);
    const db = createMetaDb(client);
    const taskStore = new DrizzleTaskStore(db as never);
    const modules = createApiHostRouteModules(
      options({ metaDb: db as never }),
      resources({ analysisStores: { taskStore } as never }),
    );
    const questions = modules.questions!.service;
    const tasks = modules.tasks!.service!;
    const projectId = 'project-1';
    const organizationId = 'org-1';
    const runner = await taskStore.registerRunner({
      organizationId,
      deviceId: 'device-1',
      deviceName: 'macbook',
      agent: 'claude',
      agentVersion: null,
      capabilities: {
        models: [],
        model_discovery: { source: 'fallback', reason: 'Not reported.' },
      },
      credentialKeyId: 'key-1',
      agentCredentialKeyId: 'agent-key-1',
      now: Date.now(),
    });
    await taskStore.setTaskSourceFolders(
      projectId,
      'device-1',
      [{ path: '/repo', primary: true }],
      Date.now(),
    );
    const task = await tasks.createTask({
      projectId,
      runnerId: runner.id,
      actorType: 'user',
      actorId: 'user-1',
      prompt: 'Fix the failing test',
      model: null,
      reasoningEffort: null,
      contextRefs: [],
    });
    const runId = task.latest_run!.id;
    await taskStore.claimNextRun({
      organizationId,
      runnerId: runner.id,
      now: Date.now(),
      leaseMs: 60_000,
    });
    await taskStore.markRunRunning(projectId, runner.id, runId, 1, Date.now());
    const asked = await taskStore.askRunQuestion({
      projectId,
      runnerId: runner.id,
      runId,
      attempt: 1,
      text: 'Which timezone should I reproduce with?',
      result: {},
      now: Date.now(),
    });
    const ledger = await questions.ask({
      projectId,
      origin: 'task',
      originRef: { task_id: task.id, task_question_id: asked!.question.id, run_id: runId },
      externalKey: `task:${asked!.question.id}`,
      prompt: { items: [{ text: asked!.question.text, options: [], multi_select: false }] },
      context: task.prompt,
      askedByType: 'runner',
      askedById: runner.id,
    });

    const answered = await questions.answerByHuman({
      projectId,
      questionId: ledger.question.id,
      actor: { type: 'user', id: 'user-2' },
      answer: { text: 'UTC+8' },
    });
    expect(answered.answer?.text).toBe('UTC+8');

    const stored = await taskStore.getTask(projectId, task.id);
    expect(stored?.stage).toBe('queued');
    const questionsInTask = await taskStore.listQuestions(projectId, task.id);
    expect(questionsInTask[0]).toMatchObject({
      status: 'answered',
      answer: 'UTC+8',
      answered_by_type: 'user',
      answered_by_id: 'user-2',
    });
    const runs = await taskStore.listRuns(projectId, task.id);
    expect(runs).toHaveLength(2);
    expect(runs[1]).toMatchObject({ status: 'queued', runner_id: runner.id });
  });
});
