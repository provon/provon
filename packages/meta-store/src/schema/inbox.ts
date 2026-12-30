import { foreignKey, index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { InboxActivityKind, InboxItemKind } from '@provon/inbox/inbox';
import type { InboxNotificationScope } from '@provon/inbox/inbox-notifications';
import { agentTaskComments, agentTasks } from './tasks.js';
import { projects, users } from './tenancy.js';

export const projectInboxNotifications = sqliteTable(
  'project_inbox_notifications',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    scope: text('scope').$type<InboxNotificationScope>().notNull().default('mine'),
    kinds: text('kinds', { mode: 'json' }).$type<Record<InboxItemKind, boolean>>().notNull(),
    system: integer('system', { mode: 'boolean' }).notNull().default(false),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.userId] }),
  }),
);

/**
 * One member's handling of one task's current inbox item. Item ids name the
 * handoff or comment the member read, archived, or snoozed; a newer item has a
 * new id, so it arrives unread, unarchived, and awake without clearing this row.
 */
export const projectInboxStates = sqliteTable(
  'project_inbox_states',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    taskId: text('task_id').notNull(),
    readItemId: text('read_item_id'),
    archivedItemId: text('archived_item_id'),
    snoozedItemId: text('snoozed_item_id'),
    snoozedUntil: integer('snoozed_until'),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.userId, table.taskId] }),
    taskFk: foreignKey({
      columns: [table.projectId, table.taskId],
      foreignColumns: [agentTasks.projectId, agentTasks.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
  }),
);

/**
 * The latest comment notification each member received on a task: a mention, a
 * reply to their comment, or a comment on a task they follow. New activity
 * replaces the row, so a task keeps at most one activity item per member.
 */
export const projectInboxActivities = sqliteTable(
  'project_inbox_activities',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    taskId: text('task_id').notNull(),
    recipientUserId: text('recipient_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    commentId: text('comment_id').notNull(),
    kind: text('kind').$type<InboxActivityKind>().notNull(),
    actorType: text('actor_type').notNull(),
    actorId: text('actor_id').notNull(),
    excerpt: text('excerpt').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.taskId, table.recipientUserId] }),
    taskFk: foreignKey({
      columns: [table.projectId, table.taskId],
      foreignColumns: [agentTasks.projectId, agentTasks.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    commentFk: foreignKey({
      columns: [table.projectId, table.commentId],
      foreignColumns: [agentTaskComments.projectId, agentTaskComments.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    recipientIdx: index('idx_project_inbox_activities_recipient').on(
      table.projectId,
      table.recipientUserId,
      table.createdAt,
    ),
  }),
);
