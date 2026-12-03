export const TELEMETRY_QUEUE_ROLES = ['ingest', 'gateway-telemetry', 'telemetry-summary'] as const;
export type TelemetryQueueRole = (typeof TELEMETRY_QUEUE_ROLES)[number];
export type TelemetryQueueNames = Record<TelemetryQueueRole, string>;

export interface TelemetryQueueNameBindings {
  PROVON_TELEMETRY_QUEUE_NAMES?: string;
}

/** Deployment owns physical queue names; runtime only knows consumer roles. */
export function readTelemetryQueueNames(env: TelemetryQueueNameBindings): TelemetryQueueNames {
  let names: unknown;
  try {
    names = JSON.parse(env.PROVON_TELEMETRY_QUEUE_NAMES ?? '');
  } catch {
    throw new Error('PROVON_TELEMETRY_QUEUE_NAMES must be a JSON queue role mapping.');
  }
  if (!names || typeof names !== 'object' || Array.isArray(names)) {
    throw new Error('PROVON_TELEMETRY_QUEUE_NAMES must be a JSON queue role mapping.');
  }
  const entries = Object.entries(names);
  if (
    entries.length !== TELEMETRY_QUEUE_ROLES.length ||
    entries.some(
      ([role, name]) =>
        !TELEMETRY_QUEUE_ROLES.includes(role as TelemetryQueueRole) ||
        typeof name !== 'string' ||
        !name.trim() ||
        name !== name.trim(),
    ) ||
    new Set(entries.map(([, name]) => name)).size !== TELEMETRY_QUEUE_ROLES.length
  ) {
    throw new Error(
      'PROVON_TELEMETRY_QUEUE_NAMES requires distinct names for ingest, gateway-telemetry and telemetry-summary.',
    );
  }
  return names as TelemetryQueueNames;
}

export function resolveTelemetryQueueRole(
  queueName: string,
  env: TelemetryQueueNameBindings,
): TelemetryQueueRole | undefined {
  const names = readTelemetryQueueNames(env);
  return TELEMETRY_QUEUE_ROLES.find((role) => names[role] === queueName);
}
