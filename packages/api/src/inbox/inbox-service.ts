import {
  isTaskRunnerOnline,
  type AgentTask,
  type AgentTaskQuestion,
  type AgentTaskRun,
  type AgentTaskStage,
  type AgentTaskStore,
} from '@provon/tasks/tasks';
import {
  MAX_INBOX_SNOOZE_MS,
  inboxActivityItem,
  inboxItemSnoozedUntil,
  inboxItemWakesSnooze,
  inboxViewForItem,
  isInboxItemRead,
  type InboxActivity,
  type InboxCounts,
  type InboxEntry,
  type InboxItem,
  type InboxItemTarget,
  type InboxView,
} from '@provon/inbox/inbox';
import { deriveTaskAttention } from '@provon/tasks/task-attention';
import {
  defaultInboxNotificationPreferences,
  type InboxNotificationPreferences,
} from '@provon/inbox/inbox-notifications';
import {
  inboxActorLabel,
  type InboxMember,
  type InboxMemberDirectory,
} from '@provon/inbox/inbox-members';
import type { InboxStore } from '@provon/inbox/inbox-store';

const INBOX_HANDOFF_STAGES: readonly AgentTaskStage[] = [
  'queued',
  'working',
  'needs_input',
  'review',
];
const INBOX_TASK_SCAN_LIMIT = 1_000;

/** Domain error mapped by the inbox route module onto a JSON error response. */
export class InboxError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'InboxError';
  }
}

export interface InboxServiceOptions {
  taskStore: AgentTaskStore;
  store: InboxStore;
  memberDirectory: InboxMemberDirectory;
  now?: () => number;
}

interface DerivedInboxEntry {
  entry: InboxEntry;
  view: InboxView;
}

/**
 * Application service for a project member's inbox. Each row is one task: a
 * handoff derived from task state, or the latest comment activity addressed to
 * the member, whichever is newer. The store keeps only the member's handling
 * of the current item (read, archived, snoozed), notification preferences, and
 * the latest comment activity per task.
 */
export class InboxService {
  private readonly taskStore: AgentTaskStore;
  private readonly store: InboxStore;
  private readonly memberDirectory: InboxMemberDirectory;
  private readonly now: () => number;

  constructor(options: InboxServiceOptions) {
    this.taskStore = options.taskStore;
    this.store = options.store;
    this.memberDirectory = options.memberDirectory;
    this.now = options.now ?? Date.now;
  }

  async listInbox(
    projectId: string,
    userId: string,
    view: InboxView,
  ): Promise<{ items: InboxEntry[]; counts: InboxCounts }> {
    const now = this.now();
    await this.taskStore.reconcileProjectTasks(projectId, now);
    const preferences = await this.preferencesFor(projectId, userId);
    const [handoffTasks, activities, members] = await Promise.all([
      this.taskStore.listTasks(projectId, {
        stages: INBOX_HANDOFF_STAGES,
        ...(preferences.scope === 'mine' ? { createdByUserId: userId } : {}),
        limit: INBOX_TASK_SCAN_LIMIT,
      }),
      this.store.listInboxActivities(projectId, userId),
      this.memberDirectory.listMembers(projectId),
    ]);
    const entries = await this.deriveEntries({
      projectId,
      userId,
      now,
      handoffTasks,
      activities,
      members,
    });
    const counts: InboxCounts = { inbox: 0, unread: 0, snoozed: 0, archived: 0 };
    const selected: InboxEntry[] = [];
    for (const candidate of entries) {
      counts[candidate.view] += 1;
      if (candidate.view === 'inbox' && !candidate.entry.read) counts.unread += 1;
      if (candidate.view === view) selected.push(candidate.entry);
    }
    selected.sort(
      view === 'snoozed'
        ? (left, right) => (left.snoozedUntil ?? 0) - (right.snoozedUntil ?? 0)
        : (left, right) => right.item.since - left.item.since,
    );
    return { items: selected, counts };
  }

  /** The current inbox entry for one task, whichever view it belongs to. */
  async getInboxEntry(
    projectId: string,
    userId: string,
    taskId: string,
  ): Promise<InboxEntry | null> {
    const now = this.now();
    await this.taskStore.reconcileProjectTasks(projectId, now);
    const task = await this.taskStore.getTask(projectId, taskId);
    if (!task) throw new InboxError(404, 'TASK_NOT_FOUND', 'Agent task not found.');
    const preferences = await this.preferencesFor(projectId, userId);
    const handoffEligible =
      INBOX_HANDOFF_STAGES.includes(task.stage) &&
      (preferences.scope === 'project' ||
        (task.created_by_type === 'user' && task.created_by_id === userId));
    const [activities, members] = await Promise.all([
      this.store.listInboxActivities(projectId, userId, [taskId]),
      this.memberDirectory.listMembers(projectId),
    ]);
    if (!handoffEligible && activities.length === 0) return null;
    const entries = await this.deriveEntries({
      projectId,
      userId,
      now,
      handoffTasks: handoffEligible ? [task] : [],
      activities,
      members,
    });
    return entries.find((candidate) => candidate.entry.taskId === taskId)?.entry ?? null;
  }

  async getNotificationPreferences(
    projectId: string,
    userId: string,
  ): Promise<InboxNotificationPreferences> {
    return this.preferencesFor(projectId, userId);
  }

  async updateNotificationPreferences(
    projectId: string,
    userId: string,
    preferences: InboxNotificationPreferences,
  ): Promise<InboxNotificationPreferences> {
    return this.store.setInboxNotificationPreferences(projectId, userId, preferences, this.now());
  }

  async setItemRead(
    projectId: string,
    userId: string,
    taskId: string,
    itemId: string,
    read: boolean,
  ): Promise<void> {
    await this.requireTask(projectId, taskId);
    await this.store.setInboxItemRead({
      projectId,
      userId,
      taskId,
      itemId,
      read,
      now: this.now(),
    });
  }

  async setItemsRead(
    projectId: string,
    userId: string,
    items: readonly InboxItemTarget[],
    read: boolean,
  ): Promise<number> {
    const targets = await this.filterExistingTargets(projectId, items);
    const now = this.now();
    for (const target of targets) {
      await this.store.setInboxItemRead({
        projectId,
        userId,
        taskId: target.taskId,
        itemId: target.itemId,
        read,
        now,
      });
    }
    return targets.length;
  }

  async setItemArchived(
    projectId: string,
    userId: string,
    taskId: string,
    itemId: string,
    archived: boolean,
  ): Promise<void> {
    await this.requireTask(projectId, taskId);
    await this.store.setInboxItemArchived({
      projectId,
      userId,
      taskId,
      itemId,
      archived,
      now: this.now(),
    });
  }

  async setItemsArchived(
    projectId: string,
    userId: string,
    items: readonly InboxItemTarget[],
    archived: boolean,
  ): Promise<number> {
    const targets = await this.filterExistingTargets(projectId, items);
    const now = this.now();
    for (const target of targets) {
      await this.store.setInboxItemArchived({
        projectId,
        userId,
        taskId: target.taskId,
        itemId: target.itemId,
        archived,
        now,
      });
    }
    return targets.length;
  }

  async setItemSnoozed(
    projectId: string,
    userId: string,
    taskId: string,
    itemId: string,
    until: number | null,
  ): Promise<void> {
    await this.requireTask(projectId, taskId);
    const now = this.now();
    if (until !== null) {
      if (!Number.isFinite(until) || until <= now) {
        throw new InboxError(400, 'INVALID_SNOOZE', 'Snooze time must be in the future.');
      }
      if (until - now > MAX_INBOX_SNOOZE_MS) {
        throw new InboxError(400, 'INVALID_SNOOZE', 'Snooze time is too far ahead.');
      }
    }
    await this.store.setInboxItemSnoozed({
      projectId,
      userId,
      taskId,
      itemId,
      until,
      now,
    });
  }

  private async preferencesFor(
    projectId: string,
    userId: string,
  ): Promise<InboxNotificationPreferences> {
    return (
      (await this.store.getInboxNotificationPreferences(projectId, userId)) ??
      defaultInboxNotificationPreferences()
    );
  }

  private async deriveEntries(input: {
    projectId: string;
    userId: string;
    now: number;
    handoffTasks: readonly AgentTask[];
    activities: readonly InboxActivity[];
    members: readonly InboxMember[];
  }): Promise<DerivedInboxEntry[]> {
    const { projectId, userId, now, handoffTasks, activities, members } = input;
    const handoffById = new Map(handoffTasks.map((task) => [task.id, task]));
    const activityByTask = new Map(activities.map((activity) => [activity.taskId, activity]));
    const activityOnlyTaskIds = [...activityByTask.keys()].filter(
      (taskId) => !handoffById.has(taskId),
    );
    const activityTasks =
      activityOnlyTaskIds.length > 0
        ? await this.taskStore.listTasksByIds(projectId, activityOnlyTaskIds)
        : [];
    const taskById = new Map<string, AgentTask>();
    for (const task of handoffTasks) taskById.set(task.id, task);
    for (const task of activityTasks) taskById.set(task.id, task);
    const taskIds = [...taskById.keys()];
    if (taskIds.length === 0) return [];
    const handoffTaskIds = [...handoffById.keys()];
    const [runs, questions, runners, states] = await Promise.all([
      this.taskStore.listLatestRuns(projectId, taskIds),
      this.taskStore.listOpenQuestions(projectId, taskIds),
      handoffTaskIds.length > 0 ? this.taskStore.listRunners(projectId) : Promise.resolve([]),
      this.store.listInboxItemStates(projectId, userId, taskIds),
    ]);
    const runByTask = new Map(runs.map((run) => [run.task_id, run]));
    const questionByTask = new Map(questions.map((question) => [question.task_id, question]));
    const runnerById = new Map(runners.map((runner) => [runner.id, runner]));
    const stateByTask = new Map(states.map((state) => [state.taskId, state]));
    const derived: DerivedInboxEntry[] = [];
    for (const task of taskById.values()) {
      const latestRun = runByTask.get(task.id) ?? null;
      const openQuestion = questionByTask.get(task.id) ?? null;
      const runner = latestRun ? runnerById.get(latestRun.runner_id) : undefined;
      const handoff = handoffById.has(task.id)
        ? deriveTaskAttention({
            task: {
              stage: task.stage,
              updated_at: task.updated_at,
              latest_run: latestRun,
              open_question: openQuestion,
            },
            runner: runner
              ? {
                  online: isTaskRunnerOnline(runner, now),
                  last_seen_at: runner.last_seen_at,
                  device_name: runner.device_name,
                  session_resume: runner.capabilities.session_resume === true,
                }
              : null,
          })
        : null;
      const activity = activityByTask.get(task.id);
      const fromActivity =
        activity && !activitySupersededByTask(task, activity, latestRun, openQuestion)
          ? inboxActivityItem(
              activity,
              inboxActorLabel(activity.actorType, activity.actorId, members),
            )
          : null;
      const item = newerInboxItem(handoff, fromActivity);
      if (!item) continue;
      const state = stateByTask.get(task.id);
      if (
        state &&
        state.snoozedItemId !== null &&
        state.snoozedItemId !== item.id &&
        state.snoozedUntil !== null &&
        state.snoozedUntil > now &&
        inboxItemWakesSnooze(item)
      ) {
        // A handoff or direct mention ended the snooze early; clear it so a
        // later routine comment does not put the task back to sleep.
        await this.store.setInboxItemSnoozed({
          projectId,
          userId,
          taskId: task.id,
          itemId: item.id,
          until: null,
          now,
        });
      }
      const view = inboxViewForItem(item, state, now);
      derived.push({
        entry: {
          taskId: task.id,
          taskTitle: inboxTaskTitle(task),
          item,
          read: isInboxItemRead(item, state),
          snoozedUntil: view === 'snoozed' ? inboxItemSnoozedUntil(item, state, now) : null,
        },
        view,
      });
    }
    return derived;
  }

  private async requireTask(projectId: string, taskId: string): Promise<void> {
    const task = await this.taskStore.getTask(projectId, taskId);
    if (!task) throw new InboxError(404, 'TASK_NOT_FOUND', 'Agent task not found.');
  }

  private async filterExistingTargets(
    projectId: string,
    items: readonly InboxItemTarget[],
  ): Promise<InboxItemTarget[]> {
    const uniqueByTask = new Map<string, InboxItemTarget>();
    for (const item of items) uniqueByTask.set(item.taskId, item);
    if (uniqueByTask.size === 0) return [];
    const tasks = await this.taskStore.listTasksByIds(projectId, [...uniqueByTask.keys()]);
    const existing = new Set(tasks.map((task) => task.id));
    return [...uniqueByTask.values()].filter((target) => existing.has(target.taskId));
  }
}

function newerInboxItem(handoff: InboxItem | null, activity: InboxItem | null): InboxItem | null {
  if (!handoff) return activity;
  if (!activity) return handoff;
  return activity.since > handoff.since ? activity : handoff;
}

/** Whether a later run, question, or acceptance has already moved the task past a comment. */
function activitySupersededByTask(
  task: AgentTask,
  activity: InboxActivity,
  latestRun: AgentTaskRun | null,
  openQuestion: AgentTaskQuestion | null,
): boolean {
  if (task.accepted_at !== null && task.accepted_at > activity.createdAt) return true;
  if (latestRun && latestRun.created_at > activity.createdAt) return true;
  if (latestRun?.completed_at != null && latestRun.completed_at > activity.createdAt) return true;
  if (openQuestion && openQuestion.asked_at > activity.createdAt) return true;
  return false;
}

function inboxTaskTitle(task: AgentTask): string {
  return task.prompt.replace(/\s+/g, ' ').trim().slice(0, 100) || 'Task';
}
