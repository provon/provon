import { and, desc, eq, inArray } from 'drizzle-orm';
import type { InboxActivity, InboxItemState } from '@provon/inbox/inbox';
import type { InboxNotificationPreferences } from '@provon/inbox/inbox-notifications';
import type {
  InboxStore,
  RecordInboxActivityInput,
  SetInboxItemArchivedInput,
  SetInboxItemReadInput,
  SetInboxItemSnoozedInput,
} from '@provon/inbox/inbox-store';
import type { MetaDb } from '../db/meta-db.js';
import {
  projectInboxActivities,
  projectInboxNotifications,
  projectInboxStates,
} from '../schema/inbox.js';

/**
 * Drizzle-backed project inbox persistence: per-member state, notification
 * preferences, and the latest comment activity addressed to each member.
 */
export class DrizzleInboxStore implements InboxStore {
  constructor(private readonly db: MetaDb) {}

  async getInboxNotificationPreferences(
    projectId: string,
    userId: string,
  ): Promise<InboxNotificationPreferences | null> {
    const row = await this.db
      .select({
        scope: projectInboxNotifications.scope,
        kinds: projectInboxNotifications.kinds,
        system: projectInboxNotifications.system,
      })
      .from(projectInboxNotifications)
      .where(
        and(
          eq(projectInboxNotifications.projectId, projectId),
          eq(projectInboxNotifications.userId, userId),
        ),
      )
      .limit(1)
      .then((rows) => rows[0]);
    return row ? { scope: row.scope, kinds: row.kinds, system: row.system } : null;
  }

  async setInboxNotificationPreferences(
    projectId: string,
    userId: string,
    preferences: InboxNotificationPreferences,
    now: number,
  ): Promise<InboxNotificationPreferences> {
    const values = {
      projectId,
      userId,
      scope: preferences.scope,
      kinds: preferences.kinds,
      system: preferences.system,
      updatedAt: now,
    };
    await this.db
      .insert(projectInboxNotifications)
      .values(values)
      .onConflictDoUpdate({
        target: [projectInboxNotifications.projectId, projectInboxNotifications.userId],
        set: {
          scope: values.scope,
          kinds: values.kinds,
          system: values.system,
          updatedAt: values.updatedAt,
        },
      });
    return { scope: preferences.scope, kinds: preferences.kinds, system: preferences.system };
  }

  async listInboxItemStates(
    projectId: string,
    userId: string,
    taskIds: readonly string[],
  ): Promise<InboxItemState[]> {
    if (taskIds.length === 0) return [];
    const rows = await this.db
      .select({
        taskId: projectInboxStates.taskId,
        readItemId: projectInboxStates.readItemId,
        archivedItemId: projectInboxStates.archivedItemId,
        snoozedItemId: projectInboxStates.snoozedItemId,
        snoozedUntil: projectInboxStates.snoozedUntil,
      })
      .from(projectInboxStates)
      .where(
        and(
          eq(projectInboxStates.projectId, projectId),
          eq(projectInboxStates.userId, userId),
          inArray(projectInboxStates.taskId, [...taskIds]),
        ),
      );
    return rows;
  }

  async setInboxItemRead(input: SetInboxItemReadInput): Promise<void> {
    const readItemId = input.read ? input.itemId : null;
    await this.db
      .insert(projectInboxStates)
      .values({
        projectId: input.projectId,
        userId: input.userId,
        taskId: input.taskId,
        readItemId,
        updatedAt: input.now,
      })
      .onConflictDoUpdate({
        target: [
          projectInboxStates.projectId,
          projectInboxStates.userId,
          projectInboxStates.taskId,
        ],
        set: { readItemId, updatedAt: input.now },
      });
  }

  async setInboxItemArchived(input: SetInboxItemArchivedInput): Promise<void> {
    const archivedItemId = input.archived ? input.itemId : null;
    const clearSnooze = input.archived ? { snoozedItemId: null, snoozedUntil: null } : {};
    await this.db
      .insert(projectInboxStates)
      .values({
        projectId: input.projectId,
        userId: input.userId,
        taskId: input.taskId,
        archivedItemId,
        ...clearSnooze,
        updatedAt: input.now,
      })
      .onConflictDoUpdate({
        target: [
          projectInboxStates.projectId,
          projectInboxStates.userId,
          projectInboxStates.taskId,
        ],
        set: { archivedItemId, ...clearSnooze, updatedAt: input.now },
      });
  }

  async setInboxItemSnoozed(input: SetInboxItemSnoozedInput): Promise<void> {
    const snoozedItemId = input.until === null ? null : input.itemId;
    const clearArchive = input.until === null ? {} : { archivedItemId: null };
    await this.db
      .insert(projectInboxStates)
      .values({
        projectId: input.projectId,
        userId: input.userId,
        taskId: input.taskId,
        snoozedItemId,
        snoozedUntil: input.until,
        ...clearArchive,
        updatedAt: input.now,
      })
      .onConflictDoUpdate({
        target: [
          projectInboxStates.projectId,
          projectInboxStates.userId,
          projectInboxStates.taskId,
        ],
        set: {
          snoozedItemId,
          snoozedUntil: input.until,
          ...clearArchive,
          updatedAt: input.now,
        },
      });
  }

  async recordInboxActivities(inputs: readonly RecordInboxActivityInput[]): Promise<void> {
    for (const input of inputs) {
      const values = {
        projectId: input.projectId,
        taskId: input.taskId,
        recipientUserId: input.recipientUserId,
        commentId: input.commentId,
        kind: input.kind,
        actorType: input.actorType,
        actorId: input.actorId,
        excerpt: input.excerpt,
        createdAt: input.createdAt,
      };
      await this.db
        .insert(projectInboxActivities)
        .values(values)
        .onConflictDoUpdate({
          target: [
            projectInboxActivities.projectId,
            projectInboxActivities.taskId,
            projectInboxActivities.recipientUserId,
          ],
          set: {
            commentId: values.commentId,
            kind: values.kind,
            actorType: values.actorType,
            actorId: values.actorId,
            excerpt: values.excerpt,
            createdAt: values.createdAt,
          },
        });
    }
  }

  async listInboxActivities(
    projectId: string,
    userId: string,
    taskIds?: readonly string[],
  ): Promise<InboxActivity[]> {
    if (taskIds && taskIds.length === 0) return [];
    const conditions = [
      eq(projectInboxActivities.projectId, projectId),
      eq(projectInboxActivities.recipientUserId, userId),
    ];
    if (taskIds) conditions.push(inArray(projectInboxActivities.taskId, [...taskIds]));
    const rows = await this.db
      .select({
        taskId: projectInboxActivities.taskId,
        commentId: projectInboxActivities.commentId,
        kind: projectInboxActivities.kind,
        actorType: projectInboxActivities.actorType,
        actorId: projectInboxActivities.actorId,
        excerpt: projectInboxActivities.excerpt,
        createdAt: projectInboxActivities.createdAt,
      })
      .from(projectInboxActivities)
      .where(and(...conditions))
      .orderBy(desc(projectInboxActivities.createdAt), desc(projectInboxActivities.commentId));
    return rows;
  }
}
