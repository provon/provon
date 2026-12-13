import { index, integer, primaryKey, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core';
import type {
  WebhookDeliveryStatus,
  WebhookEventType,
  WebhookFindingEvent,
} from '../webhooks/types.js';
import { projects } from './tenancy.js';

/**
 * Project-scoped outbound webhook subscriptions. The signing secret is sealed
 * with the deployment secret; the plaintext is shown exactly once on creation
 * or rotation.
 */
export const webhookEndpoints = sqliteTable(
  'webhook_endpoints',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    id: text('id').notNull(),
    name: text('name').notNull(),
    url: text('url').notNull(),
    signingSecretEncrypted: text('signing_secret_encrypted').notNull(),
    eventsJson: text('events_json', { mode: 'json' })
      .$type<WebhookFindingEvent[]>()
      .notNull()
      .default([]),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    lastTestedAt: integer('last_tested_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    projectEnabledIdx: index('idx_webhook_endpoints_project_enabled').on(
      table.projectId,
      table.enabled,
    ),
  }),
);

/**
 * One delivery attempt queue row per endpoint per logical event. The unique
 * (endpoint, event) key makes fan-out idempotent when the same Finding change
 * is observed more than once.
 */
export const webhookDeliveries = sqliteTable(
  'webhook_deliveries',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    id: text('id').notNull(),
    endpointId: text('endpoint_id').notNull(),
    eventId: text('event_id').notNull(),
    eventType: text('event_type').$type<WebhookEventType>().notNull(),
    payloadJson: text('payload_json', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    status: text('status').$type<WebhookDeliveryStatus>().notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull(),
    nextAttemptAt: integer('next_attempt_at').notNull(),
    lastStatusCode: integer('last_status_code'),
    lastError: text('last_error'),
    deliveredAt: integer('delivered_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    endpointEventUnique: unique('webhook_deliveries_endpoint_event_unique').on(
      table.projectId,
      table.endpointId,
      table.eventId,
    ),
    dueIdx: index('idx_webhook_deliveries_due').on(table.status, table.nextAttemptAt),
    endpointIdx: index('idx_webhook_deliveries_endpoint').on(
      table.projectId,
      table.endpointId,
      table.createdAt,
    ),
  }),
);
