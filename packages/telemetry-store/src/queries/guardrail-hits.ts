import { sql, type SQL } from 'drizzle-orm';
import { isGuardrailPluginId } from '@provon/observability/guardrails/hits';
import type { TelemetrySqlDialect } from '../sql/dialect.js';

/** JSON key extraction stays bound; plugin ids are keys, never SQL fragments. */
export function guardrailHitCount(
  column: SQL,
  pluginId: string,
  dialect: TelemetrySqlDialect,
): SQL {
  if (!isGuardrailPluginId(pluginId)) throw new Error('Invalid guardrail plugin id');
  return dialect.name === 'basin-sql'
    ? sql`coalesce(json_get_int(${column}, ${pluginId}), 0)`
    : sql`coalesce(CAST(json_extract_string(${column}, ${`$."${pluginId}"`}) AS BIGINT), 0)`;
}
