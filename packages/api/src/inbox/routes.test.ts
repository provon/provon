import { describe, expect, it } from 'vitest';
import type { AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import type { MembershipRole } from '@provon/auth/access/roles';
import type {
  AgentTask,
  AgentTaskQuestion,
  AgentTaskRun,
  AgentTaskStore,
  TaskRunner,
} from '@provon/tasks/tasks';
import type { InboxActivity, InboxItemState } from '@provon/inbox/inbox';
import type { InboxNotificationPreferences } from '@provon/inbox/inbox-notifications';
import type {
  InboxStore,
  RecordInboxActivityInput,
  SetInboxItemArchivedInput,
  SetInboxItemReadInput,
  SetInboxItemSnoozedInput,
} from '@provon/inbox/inbox-store';
import type { InboxMember } from '@provon/inbox/inbox-members';
import { InboxService } from './inbox-service.js';
import { createInboxRoutes } from './routes.js';

const PROJECT = 'test-project';
const BASE = `/v1/projects/${PROJECT}`;
const OWNER = 'user-member';
const ADMIN = 'user-admin';

function userResolverFor(role: MembershipRole, userId: string): AuthResolver {
  return {
    async resolve() {
      return {
        organizationId: 'test-org',
        projectId: PROJECT,
        actor: {
          type: 'user',
          userId,
          workspace: {
            canCreateOrganizations: false,
            organizations: [{ id: 'test-org', role, projects: [{ id: PROJECT, role }] }],
          },
        },
      };
    },
  };
}

function apiKeyResolver(): AuthResolver {
  return {
    async resolve(): Promise<RequestContext> {
      return {
        organizationId: 'test-org',
        projectId: PROJECT,
        actor: {
          type: 'api_key',
          apiKeyId: 'key-test',
          apiKeyCapabilities: ['tasks:read', 'tasks:write'],
          apiKeyScope: { type: 'project', orgId: 'test-org', projectId: PROJECT },
          accessState: 'active',
        },
      };
    },
  };
}

class MemoryInboxStore implements InboxStore {
  preferences = new Map<string, InboxNotificationPreferences>();
  states = new Map<string, InboxItemState>();
  activities = new Map<string, InboxActivity>();

  private key(projectId: string, userId: string, taskId: string): string {
    return `${projectId}\u0000${userId}\u0000${taskId}`;
  }

  async getInboxNotificationPreferences(
    projectId: string,
    userId: string,
  ): Promise<InboxNotificationPreferences | null> {
    return this.preferences.get(`${projectId}\u0000${userId}`) ?? null;
  }

  async setInboxNotificationPreferences(
    projectId: string,
    userId: string,
    preferences: InboxNotificationPreferences,
  ): Promise<InboxNotificationPreferences> {
    this.preferences.set(`${projectId}\u0000${userId}`, preferences);
    return preferences;
  }

  async listInboxItemStates(
    projectId: string,
    userId: string,
    taskIds: readonly string[],
  ): Promise<InboxItemState[]> {
    return taskIds
      .map((taskId) => this.states.get(this.key(projectId, userId, taskId)))
      .filter((state): state is InboxItemState => state !== undefined);
  }

  async setInboxItemRead(input: SetInboxItemReadInput): Promise<void> {
    this.update(input, { readItemId: input.read ? input.itemId : null });
  }

  async setInboxItemArchived(input: SetInboxItemArchivedInput): Promise<void> {
    this.update(input, {
      archivedItemId: input.archived ? input.itemId : null,
      ...(input.archived ? { snoozedItemId: null, snoozedUntil: null } : {}),
    });
  }

  async setInboxItemSnoozed(input: SetInboxItemSnoozedInput): Promise<void> {
    this.update(input, {
      snoozedItemId: input.until === null ? null : input.itemId,
      snoozedUntil: input.until,
      ...(input.until === null ? {} : { archivedItemId: null }),
    });
  }

  async recordInboxActivities(inputs: readonly RecordInboxActivityInput[]): Promise<void> {
    for (const input of inputs) {
      this.activities.set(this.key(input.projectId, input.recipientUserId, input.taskId), {
        taskId: input.taskId,
        commentId: input.commentId,
        kind: input.kind,
        actorType: input.actorType,
        actorId: input.actorId,
        excerpt: input.excerpt,
        createdAt: input.createdAt,
      });
    }
  }

  async listInboxActivities(
    projectId: string,
    userId: string,
    taskIds?: readonly string[],
  ): Promise<InboxActivity[]> {
    const prefix = `${projectId}\u0000${userId}\u0000`;
    return [...this.activities.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, activity]) => activity)
      .filter((activity) => !taskIds || taskIds.includes(activity.taskId))
      .sort(
        (left, right) =>
          right.createdAt - left.createdAt || right.commentId.localeCompare(left.commentId),
      );
  }

  private update(
    input: { projectId: string; userId: string; taskId: string },
    patch: Partial<InboxItemState>,
  ): void {
    const key = this.key(input.projectId, input.userId, input.taskId);
    const current = this.states.get(key) ?? {
      taskId: input.taskId,
      readItemId: null,
      archivedItemId: null,
      snoozedItemId: null,
      snoozedUntil: null,
    };
    this.states.set(key, { ...current, ...patch });
  }
}

function runner(overrides: Partial<TaskRunner> = {}): TaskRunner {
  return {
    id: 'atrt_1',
    project_id: PROJECT,
    device_id: 'device-1',
    device_name: 'Studio Mac',
    agent: 'claude',
    agent_version: '1.0.0',
    status: 'online',
    capabilities: { models: [], session_resume: true },
    max_concurrent_tasks: 1,
    wake_seq: 0,
    last_seen_at: 9_000,
    created_at: 1_000,
    updated_at: 9_000,
    ...overrides,
  };
}

function task(overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id: 'atask_1',
    project_id: PROJECT,
    prompt: 'Open a PR for CSV export',
    attachments: [],
    context_refs: [],
    source_folders: [{ path: '/workspace/project', primary: true }],
    stage: 'needs_input',
    created_by_type: 'user',
    created_by_id: OWNER,
    accepted_at: null,
    accepted_by_type: null,
    accepted_by_id: null,
    created_at: 2_000,
    updated_at: 4_000,
    ...overrides,
  };
}

function run(overrides: Partial<AgentTaskRun> = {}): AgentTaskRun {
  return {
    id: 'atrn_1',
    project_id: PROJECT,
    task_id: 'atask_1',
    runner_id: 'atrt_1',
    agent: 'claude',
    model: null,
    reasoning_effort: null,
    prompt: 'Open a PR for CSV export',
    resume_agent_session_id: null,
    agent_session_id: 'sess-1',
    status: 'failed',
    attempts: 1,
    max_attempts: 3,
    lease_expires_at: null,
    cancel_requested_at: null,
    dispatched_at: 2_500,
    started_at: 2_600,
    completed_at: 4_000,
    failure_reason: 'git_push_authentication',
    result: {
      agent_session_id: 'sess-1',
      base_commit: 'a'.repeat(40),
      head_commit: 'b'.repeat(40),
    },
    created_at: 2_000,
    updated_at: 4_000,
    ...overrides,
  };
}

function question(overrides: Partial<AgentTaskQuestion> = {}): AgentTaskQuestion {
  return {
    id: 'atqu_1',
    task_id: 'atask_1',
    run_id: 'atrn_1',
    text: 'Which test command should I run?',
    status: 'open',
    asked_by_type: 'runner',
    asked_by_id: 'atrt_1',
    asked_at: 3_000,
    answer: null,
    answer_attachments: [],
    answered_by_type: null,
    answered_by_id: null,
    answered_at: null,
    ...overrides,
  };
}

const MEMBERS: InboxMember[] = [
  { userId: OWNER, name: 'Olive Owner', email: 'owner@example.test' },
  { userId: 'user-alex', name: 'Alex Morgan', email: 'alex@example.test' },
];

function taskStoreFor(fixture: {
  tasks: AgentTask[];
  runs: AgentTaskRun[];
  questions: AgentTaskQuestion[];
  runners: TaskRunner[];
}): AgentTaskStore {
  return {
    async getTask(projectId: string, taskId: string) {
      return (
        fixture.tasks.find((entry) => entry.project_id === projectId && entry.id === taskId) ?? null
      );
    },
    async listTasksByIds(projectId: string, taskIds: readonly string[]) {
      return fixture.tasks.filter(
        (entry) => entry.project_id === projectId && taskIds.includes(entry.id),
      );
    },
    async listTasks(
      projectId: string,
      options: { stages?: readonly string[]; createdByUserId?: string; limit?: number } = {},
    ) {
      let tasks = fixture.tasks.filter((entry) => entry.project_id === projectId);
      if (options.stages) tasks = tasks.filter((entry) => options.stages!.includes(entry.stage));
      if (options.createdByUserId) {
        tasks = tasks.filter((entry) => entry.created_by_id === options.createdByUserId);
      }
      return tasks.slice(0, options.limit ?? 50);
    },
    async listLatestRuns(projectId: string, taskIds: readonly string[]) {
      return fixture.runs.filter(
        (entry) => entry.project_id === projectId && taskIds.includes(entry.task_id),
      );
    },
    async listOpenQuestions(_projectId: string, taskIds: readonly string[]) {
      return fixture.questions.filter(
        (entry) => entry.status === 'open' && taskIds.includes(entry.task_id),
      );
    },
    async listRunners(projectId: string) {
      return fixture.runners.filter((entry) => entry.project_id === projectId);
    },
    async reconcileProjectTasks() {},
  } as unknown as AgentTaskStore;
}

function setup(fixture?: {
  tasks?: AgentTask[];
  runs?: AgentTaskRun[];
  questions?: AgentTaskQuestion[];
  runners?: TaskRunner[];
  now?: number;
}) {
  const data = {
    tasks: fixture?.tasks ?? [task()],
    runs: fixture?.runs ?? [run()],
    questions: fixture?.questions ?? [],
    runners: fixture?.runners ?? [runner()],
  };
  const store = new MemoryInboxStore();
  const service = new InboxService({
    taskStore: taskStoreFor(data),
    store,
    memberDirectory: { listMembers: async () => MEMBERS },
    now: () => fixture?.now ?? 10_000,
  });
  const member = createInboxRoutes({
    service,
    authResolver: userResolverFor('MEMBER', OWNER),
  });
  const admin = createInboxRoutes({
    service,
    authResolver: userResolverFor('ADMIN', ADMIN),
  });
  const apiKey = createInboxRoutes({ service, authResolver: apiKeyResolver() });
  return { data, store, member, admin, apiKey };
}

const json = (method: string, body: unknown) => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

describe('inbox routes', () => {
  it('lists derived inbox items for the preferred scope', async () => {
    const { member, admin } = setup();
    expect(await (await member.request(`${BASE}/inbox`)).json()).toMatchObject({
      items: [
        {
          taskId: 'atask_1',
          taskTitle: 'Open a PR for CSV export',
          item: {
            id: 'atrn_1',
            kind: 'unblock',
            headline: 'Restore Git push access to continue',
            progress: [{ label: 'commit', value: 'bbbbbbbbbbbb' }],
            continuesContext: true,
          },
          read: false,
          snoozedUntil: null,
        },
      ],
    });
    expect(await (await admin.request(`${BASE}/inbox`)).json()).toEqual({
      items: [],
      counts: { inbox: 0, unread: 0, snoozed: 0, archived: 0 },
    });

    const updated = await admin.request(
      `${BASE}/inbox/notifications`,
      json('PUT', { scope: 'project' }),
    );
    expect(updated.status).toBe(200);
    expect(await (await admin.request(`${BASE}/inbox`)).json()).toMatchObject({
      items: [{ taskId: 'atask_1' }],
    });
  });

  it('shows the newest handoff first and derives answer and review items', async () => {
    const { member } = setup({
      tasks: [
        task({ id: 'atask_answer', created_at: 2_000, updated_at: 3_000 }),
        task({ id: 'atask_review', stage: 'review', created_at: 1_000, updated_at: 5_000 }),
      ],
      runs: [
        run({ id: 'atrn_answer', task_id: 'atask_answer', completed_at: 2_000 }),
        run({
          id: 'atrn_review',
          task_id: 'atask_review',
          status: 'completed',
          failure_reason: null,
          completed_at: 5_000,
          result: { agent_session_id: 'sess-2' },
        }),
      ],
      questions: [question({ task_id: 'atask_answer', asked_at: 3_000 })],
    });
    const body = (await (await member.request(`${BASE}/inbox`)).json()) as {
      items: Array<{ taskId: string; item: { kind: string; id: string } }>;
    };
    expect(body.items.map((entry) => [entry.taskId, entry.item.kind])).toEqual([
      ['atask_review', 'review'],
      ['atask_answer', 'answer'],
    ]);
  });

  it('marks read, archives and snoozes only the handoff named by item_id', async () => {
    const { member } = setup();
    expect(
      (
        await member.request(
          `${BASE}/inbox/tasks/atask_1/read`,
          json('POST', { item_id: 'atrn_1' }),
        )
      ).status,
    ).toBe(200);
    expect(await (await member.request(`${BASE}/inbox`)).json()).toMatchObject({
      items: [{ taskId: 'atask_1', read: true }],
    });

    expect(
      (
        await member.request(
          `${BASE}/inbox/tasks/atask_1/archive`,
          json('POST', { item_id: 'atrn_1' }),
        )
      ).status,
    ).toBe(200);
    expect(await (await member.request(`${BASE}/inbox`)).json()).toEqual({
      items: [],
      counts: { inbox: 0, unread: 0, snoozed: 0, archived: 1 },
    });
    expect(await (await member.request(`${BASE}/inbox?view=archived`)).json()).toMatchObject({
      items: [{ taskId: 'atask_1', item: { id: 'atrn_1' } }],
      counts: { inbox: 0, unread: 0, snoozed: 0, archived: 1 },
    });

    await member.request(
      `${BASE}/inbox/tasks/atask_1/archive`,
      json('POST', { item_id: 'atrn_1', archived: false }),
    );
    expect(await (await member.request(`${BASE}/inbox`)).json()).toMatchObject({
      items: [{ taskId: 'atask_1' }],
    });

    const until = 10_000 + 3_600_000;
    expect(
      (
        await member.request(
          `${BASE}/inbox/tasks/atask_1/snooze`,
          json('POST', { item_id: 'atrn_1', until }),
        )
      ).status,
    ).toBe(200);
    expect(await (await member.request(`${BASE}/inbox`)).json()).toEqual({
      items: [],
      counts: { inbox: 0, unread: 0, snoozed: 1, archived: 0 },
    });
    expect(await (await member.request(`${BASE}/inbox?view=snoozed`)).json()).toMatchObject({
      items: [{ taskId: 'atask_1', snoozedUntil: until }],
      counts: { inbox: 0, unread: 0, snoozed: 1, archived: 0 },
    });
    await member.request(
      `${BASE}/inbox/tasks/atask_1/snooze`,
      json('POST', { item_id: 'atrn_1', until: null }),
    );
    expect(await (await member.request(`${BASE}/inbox`)).json()).toMatchObject({
      items: [{ taskId: 'atask_1' }],
    });
  });

  it('wakes a snoozed task when a newer handoff arrives', async () => {
    const { data, store, member } = setup();
    const until = 10_000 + 3_600_000;
    await member.request(
      `${BASE}/inbox/tasks/atask_1/snooze`,
      json('POST', { item_id: 'atrn_1', until }),
    );
    expect(await (await member.request(`${BASE}/inbox?view=snoozed`)).json()).toMatchObject({
      items: [{ taskId: 'atask_1' }],
    });

    data.runs = [
      run({
        id: 'atrn_2',
        failure_reason: 'source_folder_unavailable',
        result: null,
      }),
    ];
    expect(await (await member.request(`${BASE}/inbox?view=snoozed`)).json()).toEqual({
      items: [],
      counts: { inbox: 1, unread: 1, snoozed: 0, archived: 0 },
    });
    expect(await (await member.request(`${BASE}/inbox`)).json()).toMatchObject({
      items: [{ taskId: 'atask_1', item: { id: 'atrn_2', kind: 'unblock' }, read: false }],
      counts: { inbox: 1, unread: 1, snoozed: 0, archived: 0 },
    });
    expect(store.states.size).toBe(1);
  });

  it('validates snooze times and unknown tasks', async () => {
    const { member } = setup();
    expect(
      (
        await member.request(
          `${BASE}/inbox/tasks/atask_1/snooze`,
          json('POST', { item_id: 'atrn_1', until: 5_000 }),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await member.request(
          `${BASE}/inbox/tasks/atask_1/snooze`,
          json('POST', { item_id: 'atrn_1', until: 10_000 + 400 * 24 * 60 * 60 * 1000 }),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await member.request(
          `${BASE}/inbox/tasks/atask_missing/read`,
          json('POST', { item_id: 'atrn_1' }),
        )
      ).status,
    ).toBe(404);
    expect(
      (await member.request(`${BASE}/inbox/tasks/atask_1/read`, json('POST', {}))).status,
    ).toBe(400);
  });

  it('defaults notification preferences, rejects invalid input and refuses API keys', async () => {
    const { member, apiKey } = setup();
    expect(await (await member.request(`${BASE}/inbox/notifications`)).json()).toEqual({
      preferences: {
        scope: 'mine',
        kinds: {
          answer: true,
          unblock: true,
          reconnect: true,
          decide: true,
          review: true,
          mention: true,
          reply: true,
          comment: true,
        },
        system: false,
      },
    });
    const updated = await member.request(
      `${BASE}/inbox/notifications`,
      json('PUT', { scope: 'project', system: true, kinds: { review: false } }),
    );
    expect(updated.status).toBe(200);
    expect(await updated.json()).toEqual({
      preferences: {
        scope: 'project',
        kinds: {
          answer: true,
          unblock: true,
          reconnect: true,
          decide: true,
          review: false,
          mention: true,
          reply: true,
          comment: true,
        },
        system: true,
      },
    });
    expect(
      (await member.request(`${BASE}/inbox/notifications`, json('PUT', { scope: 'team' }))).status,
    ).toBe(400);
    expect((await apiKey.request(`${BASE}/inbox`)).status).toBe(403);
    expect((await apiKey.request(`${BASE}/inbox/notifications`)).status).toBe(403);
    expect(
      (
        await apiKey.request(
          `${BASE}/inbox/tasks/atask_1/read`,
          json('POST', { item_id: 'atrn_1' }),
        )
      ).status,
    ).toBe(403);
  });

  it('rejects an unknown view', async () => {
    const { member } = setup();
    expect((await member.request(`${BASE}/inbox?view=later`)).status).toBe(400);
  });

  it('merges comment activity with handoffs and includes activity on tasks without one', async () => {
    const { store, member, admin } = setup({
      tasks: [
        task({ id: 'atask_handoff', updated_at: 4_000 }),
        task({
          id: 'atask_comment',
          stage: 'queued',
          prompt: 'Polish the docs',
          updated_at: 2_000,
        }),
      ],
      runs: [run({ id: 'atrn_handoff', task_id: 'atask_handoff', completed_at: 4_000 })],
    });
    await store.recordInboxActivities([
      {
        projectId: PROJECT,
        taskId: 'atask_handoff',
        commentId: 'atcm_mention',
        kind: 'mention',
        actorType: 'user',
        actorId: 'user-alex',
        recipientUserId: OWNER,
        excerpt: 'Can you check the migration?',
        createdAt: 6_000,
      },
      {
        projectId: PROJECT,
        taskId: 'atask_comment',
        commentId: 'atcm_comment',
        kind: 'comment',
        actorType: 'user',
        actorId: 'user-alex',
        recipientUserId: OWNER,
        excerpt: 'Added a section about inbox.',
        createdAt: 3_000,
      },
    ]);
    const body = (await (await member.request(`${BASE}/inbox`)).json()) as {
      items: Array<{
        taskId: string;
        taskTitle: string;
        item: { id: string; kind: string; headline: string; guidance: string | null };
        read: boolean;
      }>;
    };
    expect(body.items.map((entry) => [entry.taskId, entry.item.kind, entry.item.id])).toEqual([
      ['atask_handoff', 'mention', 'atcm_mention'],
      ['atask_comment', 'comment', 'atcm_comment'],
    ]);
    expect(body.items[0]).toMatchObject({
      taskTitle: 'Open a PR for CSV export',
      item: {
        headline: 'Alex Morgan mentioned you',
        guidance: 'Can you check the migration?',
      },
      read: false,
    });

    // Mentions reach a member even when their notification scope is "mine".
    await store.recordInboxActivities([
      {
        projectId: PROJECT,
        taskId: 'atask_comment',
        commentId: 'atcm_for_admin',
        kind: 'mention',
        actorType: 'user',
        actorId: 'user-alex',
        recipientUserId: ADMIN,
        excerpt: 'Could you review this?',
        createdAt: 7_000,
      },
    ]);
    expect(await (await admin.request(`${BASE}/inbox`)).json()).toMatchObject({
      items: [
        {
          taskId: 'atask_comment',
          item: { kind: 'mention', headline: 'Alex Morgan mentioned you' },
          read: false,
        },
      ],
    });
  });

  it('keeps routine comments snoozed but wakes a snoozed task for a mention', async () => {
    const { store, member } = setup();
    const until = 10_000 + 3_600_000;
    await member.request(
      `${BASE}/inbox/tasks/atask_1/snooze`,
      json('POST', { item_id: 'atrn_1', until }),
    );
    await store.recordInboxActivities([
      {
        projectId: PROJECT,
        taskId: 'atask_1',
        commentId: 'atcm_comment',
        kind: 'comment',
        actorType: 'user',
        actorId: 'user-alex',
        recipientUserId: OWNER,
        excerpt: 'A routine update.',
        createdAt: 11_000,
      },
    ]);
    expect(await (await member.request(`${BASE}/inbox`)).json()).toEqual({
      items: [],
      counts: { inbox: 0, unread: 0, snoozed: 1, archived: 0 },
    });
    expect(await (await member.request(`${BASE}/inbox?view=snoozed`)).json()).toMatchObject({
      items: [
        {
          taskId: 'atask_1',
          item: { id: 'atcm_comment', kind: 'comment' },
          snoozedUntil: until,
        },
      ],
    });

    await store.recordInboxActivities([
      {
        projectId: PROJECT,
        taskId: 'atask_1',
        commentId: 'atcm_mention',
        kind: 'mention',
        actorType: 'user',
        actorId: 'user-alex',
        recipientUserId: OWNER,
        excerpt: '@Olive Owner can you take a look?',
        createdAt: 12_000,
      },
    ]);
    expect(await (await member.request(`${BASE}/inbox?view=snoozed`)).json()).toEqual({
      items: [],
      counts: { inbox: 1, unread: 1, snoozed: 0, archived: 0 },
    });
    expect(await (await member.request(`${BASE}/inbox`)).json()).toMatchObject({
      items: [{ taskId: 'atask_1', item: { id: 'atcm_mention', kind: 'mention' }, read: false }],
    });

    // The mention ended the snooze; a later routine comment stays in the inbox.
    await store.recordInboxActivities([
      {
        projectId: PROJECT,
        taskId: 'atask_1',
        commentId: 'atcm_comment_2',
        kind: 'comment',
        actorType: 'user',
        actorId: 'user-alex',
        recipientUserId: OWNER,
        excerpt: 'One more note.',
        createdAt: 13_000,
      },
    ]);
    expect(await (await member.request(`${BASE}/inbox`)).json()).toMatchObject({
      items: [{ taskId: 'atask_1', item: { id: 'atcm_comment_2', kind: 'comment' } }],
    });
    expect(await (await member.request(`${BASE}/inbox?view=snoozed`)).json()).toEqual({
      items: [],
      counts: { inbox: 1, unread: 1, snoozed: 0, archived: 0 },
    });
  });

  it('suppresses comment activity once the task moved past it', async () => {
    const { store, member } = setup({
      tasks: [task({ id: 'atask_done', stage: 'accepted', accepted_at: 8_000 })],
      runs: [run({ id: 'atrn_done', task_id: 'atask_done', completed_at: 4_000 })],
    });
    await store.recordInboxActivities([
      {
        projectId: PROJECT,
        taskId: 'atask_done',
        commentId: 'atcm_old',
        kind: 'mention',
        actorType: 'user',
        actorId: 'user-alex',
        recipientUserId: OWNER,
        excerpt: 'Old mention',
        createdAt: 6_000,
      },
    ]);
    expect(await (await member.request(`${BASE}/inbox`)).json()).toEqual({
      items: [],
      counts: { inbox: 0, unread: 0, snoozed: 0, archived: 0 },
    });

    await store.recordInboxActivities([
      {
        projectId: PROJECT,
        taskId: 'atask_done',
        commentId: 'atcm_new',
        kind: 'mention',
        actorType: 'user',
        actorId: 'user-alex',
        recipientUserId: OWNER,
        excerpt: 'New mention after acceptance',
        createdAt: 9_000,
      },
    ]);
    expect(await (await member.request(`${BASE}/inbox`)).json()).toMatchObject({
      items: [{ taskId: 'atask_done', item: { id: 'atcm_new', kind: 'mention' } }],
    });
  });

  it('returns the current inbox entry for one task', async () => {
    const { store, member } = setup();
    expect(await (await member.request(`${BASE}/inbox/tasks/atask_1`)).json()).toMatchObject({
      entry: { taskId: 'atask_1', item: { id: 'atrn_1', kind: 'unblock' }, read: false },
    });
    await store.recordInboxActivities([
      {
        projectId: PROJECT,
        taskId: 'atask_1',
        commentId: 'atcm_reply',
        kind: 'reply',
        actorType: 'user',
        actorId: 'user-alex',
        recipientUserId: OWNER,
        excerpt: 'Thanks for the pointer.',
        createdAt: 11_000,
      },
    ]);
    expect(await (await member.request(`${BASE}/inbox/tasks/atask_1`)).json()).toMatchObject({
      entry: { taskId: 'atask_1', item: { id: 'atcm_reply', kind: 'reply' }, read: false },
    });
    expect((await member.request(`${BASE}/inbox/tasks/atask_missing`)).status).toBe(404);
  });

  it('batch marks items read and archived while skipping unknown tasks', async () => {
    const { member, apiKey } = setup({
      tasks: [
        task({ id: 'atask_1', created_at: 1_000, updated_at: 2_000 }),
        task({ id: 'atask_2', stage: 'review', created_at: 1_000, updated_at: 3_000 }),
      ],
      runs: [
        run({ id: 'atrn_1', task_id: 'atask_1', completed_at: 2_000 }),
        run({
          id: 'atrn_2',
          task_id: 'atask_2',
          status: 'completed',
          failure_reason: null,
          completed_at: 3_000,
        }),
      ],
    });

    expect(
      (
        await apiKey.request(
          `${BASE}/inbox/read`,
          json('POST', { items: [{ task_id: 'atask_1', item_id: 'atrn_1' }] }),
        )
      ).status,
    ).toBe(403);
    expect((await member.request(`${BASE}/inbox/read`, json('POST', { items: [] }))).status).toBe(
      400,
    );

    const readRes = await member.request(
      `${BASE}/inbox/read`,
      json('POST', {
        items: [
          { task_id: 'atask_1', item_id: 'atrn_1' },
          { task_id: 'atask_2', item_id: 'atrn_2:review' },
          { task_id: 'atask_missing', item_id: 'atrn_x' },
        ],
        read: true,
      }),
    );
    expect(readRes.status).toBe(200);
    expect(await readRes.json()).toEqual({ ok: true, updated: 2 });
    expect(await (await member.request(`${BASE}/inbox`)).json()).toMatchObject({
      counts: { inbox: 2, unread: 0, snoozed: 0, archived: 0 },
    });

    const archiveRes = await member.request(
      `${BASE}/inbox/archive`,
      json('POST', {
        items: [{ task_id: 'atask_1', item_id: 'atrn_1' }],
        archived: true,
      }),
    );
    expect(archiveRes.status).toBe(200);
    expect(await archiveRes.json()).toEqual({ ok: true, updated: 1 });
    expect(await (await member.request(`${BASE}/inbox`)).json()).toMatchObject({
      counts: { inbox: 1, unread: 0, snoozed: 0, archived: 1 },
    });

    const unarchiveRes = await member.request(
      `${BASE}/inbox/archive`,
      json('POST', {
        items: [{ task_id: 'atask_1', item_id: 'atrn_1' }],
        archived: false,
      }),
    );
    expect(unarchiveRes.status).toBe(200);
    expect(await unarchiveRes.json()).toMatchObject({ ok: true, updated: 1 });
    expect(await (await member.request(`${BASE}/inbox`)).json()).toMatchObject({
      counts: { inbox: 2, unread: 0, snoozed: 0, archived: 0 },
    });
  });
});
