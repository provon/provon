import { sql } from 'drizzle-orm';
import { check, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { organizations } from './tenancy.js';

export const organizationTelemetryRetentionStates = sqliteTable(
  'organization_telemetry_retention_states',
  {
    organizationId: text('organization_id')
      .primaryKey()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    mutationVersion: integer('mutation_version').notNull().default(0),
    completedMutationVersion: integer('completed_mutation_version').notNull().default(0),
    completedCutoffDate: text('completed_cutoff_date'),
    completedAt: integer('completed_at'),
    leaseCutoffDate: text('lease_cutoff_date'),
    leaseMutationVersion: integer('lease_mutation_version'),
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: integer('lease_expires_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    leaseShapeCheck: check(
      'organization_telemetry_retention_states_lease_shape_check',
      sql`(
        ${table.leaseCutoffDate} IS NULL
        AND ${table.leaseMutationVersion} IS NULL
        AND ${table.leaseOwner} IS NULL
        AND ${table.leaseExpiresAt} IS NULL
      ) OR (
        ${table.leaseCutoffDate} IS NOT NULL
        AND ${table.leaseMutationVersion} IS NOT NULL
        AND ${table.leaseOwner} IS NOT NULL
        AND ${table.leaseExpiresAt} IS NOT NULL
      )`,
    ),
    completionShapeCheck: check(
      'organization_telemetry_retention_states_completion_shape_check',
      sql`(
        ${table.completedCutoffDate} IS NULL
        AND ${table.completedAt} IS NULL
      ) OR (
        ${table.completedCutoffDate} IS NOT NULL
        AND ${table.completedAt} IS NOT NULL
      )`,
    ),
    mutationVersionCheck: check(
      'organization_telemetry_retention_states_mutation_version_check',
      sql`${table.mutationVersion} >= ${table.completedMutationVersion}
        AND ${table.completedMutationVersion} >= 0`,
    ),
  }),
);
