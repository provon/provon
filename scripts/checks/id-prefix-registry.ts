/**
 * Single source of truth for business identifier prefixes.
 *
 * Every persisted entity has exactly one fixed-width prefix: four lowercase
 * letters, the first two being the domain code and the last two the entity
 * code. The body starts at offset 4, so parsers slice at a fixed position
 * without any separator. This registry is build-time / check-time data only:
 * production code keeps its own nearby prefix constants and never imports it.
 */

export type IdKind = 'random' | 'hash' | 'mixed';

export interface IdPrefixEntry {
  /** Human-readable entity name. */
  readonly entity: string;
  /** Fixed-width four-letter prefix. */
  readonly prefix: string;
  /** Whether the entity uses random ids, hash ids, or both. */
  readonly kind: IdKind;
}

export interface IdPrefixDomain {
  /** Two-letter domain code. */
  readonly code: string;
  readonly domain: string;
  readonly entities: readonly IdPrefixEntry[];
}

export const ID_PREFIX_DOMAINS: readonly IdPrefixDomain[] = [
  {
    code: 'gw',
    domain: 'Gateway',
    entities: [
      { entity: 'gateway request', prefix: 'gwrq', kind: 'random' },
      { entity: 'trace root span', prefix: 'gwrt', kind: 'hash' },
      { entity: 'attempt span', prefix: 'gwat', kind: 'hash' },
      { entity: 'provider key', prefix: 'gwky', kind: 'random' },
      { entity: 'provider credential', prefix: 'gwcr', kind: 'mixed' },
      { entity: 'model binding', prefix: 'gwmb', kind: 'random' },
      { entity: 'usage policy', prefix: 'gwpl', kind: 'random' },
      { entity: 'usage reservation', prefix: 'gwrs', kind: 'random' },
      { entity: 'usage event', prefix: 'gwue', kind: 'hash' },
      { entity: 'telemetry job', prefix: 'gwtj', kind: 'random' },
      { entity: 'telemetry worker', prefix: 'gwtw', kind: 'random' },
      { entity: 'responses object', prefix: 'gwrp', kind: 'random' },
      { entity: 'response message', prefix: 'gwms', kind: 'random' },
      { entity: 'tool call', prefix: 'gwtc', kind: 'random' },
      { entity: 'function call', prefix: 'gwfc', kind: 'random' },
      { entity: 'chat completion', prefix: 'gwcc', kind: 'random' },
      { entity: 'anthropic tool use', prefix: 'gwtu', kind: 'random' },
    ],
  },
  {
    code: 'dg',
    domain: 'Diagnostics',
    entities: [
      { entity: 'handoff record', prefix: 'dgho', kind: 'random' },
      { entity: 'work item', prefix: 'dgwi', kind: 'random' },
      { entity: 'claim token', prefix: 'dgct', kind: 'random' },
      { entity: 'backfill request key', prefix: 'dgbq', kind: 'random' },
      { entity: 'persisted finding', prefix: 'dgfn', kind: 'hash' },
      { entity: 'finding review history', prefix: 'dgrh', kind: 'hash' },
      { entity: 'finding causal relation', prefix: 'dgcr', kind: 'hash' },
      { entity: 'finding fingerprint', prefix: 'dgfp', kind: 'hash' },
      { entity: 'cluster fingerprint', prefix: 'dgcf', kind: 'hash' },
      { entity: 'observation fingerprint', prefix: 'dgob', kind: 'hash' },
      { entity: 'rule definition', prefix: 'dgrl', kind: 'hash' },
      { entity: 'rule analysis job', prefix: 'dgrj', kind: 'hash' },
      { entity: 'rule run scope', prefix: 'dgrc', kind: 'hash' },
      { entity: 'analysis span', prefix: 'dgas', kind: 'hash' },
      { entity: 'analysis target', prefix: 'dgat', kind: 'hash' },
      { entity: 'analysis revision', prefix: 'dgrv', kind: 'hash' },
      { entity: 'rule-set revision', prefix: 'dgrs', kind: 'hash' },
      { entity: 'backfill job', prefix: 'dgbj', kind: 'hash' },
      { entity: 'backfill scope', prefix: 'dgbs', kind: 'hash' },
      { entity: 'backfill revision', prefix: 'dgbv', kind: 'hash' },
      { entity: 'diagnostic backfill', prefix: 'dgdb', kind: 'hash' },
      { entity: 'activity snapshot', prefix: 'dgac', kind: 'hash' },
      { entity: 'analysis event', prefix: 'dgev', kind: 'hash' },
      { entity: 'environment fingerprint', prefix: 'dgen', kind: 'hash' },
      { entity: 'review', prefix: 'dgrw', kind: 'hash' },
      { entity: 'discovery result', prefix: 'dgdy', kind: 'hash' },
      { entity: 'review fact', prefix: 'dgft', kind: 'hash' },
      { entity: 'detector cue', prefix: 'dgcq', kind: 'hash' },
      { entity: 'signal', prefix: 'dgsg', kind: 'hash' },
    ],
  },
  {
    code: 'tn',
    domain: 'Tenancy',
    entities: [
      { entity: 'organization', prefix: 'tnor', kind: 'random' },
      { entity: 'project', prefix: 'tnpj', kind: 'random' },
      { entity: 'organization membership', prefix: 'tnom', kind: 'mixed' },
      { entity: 'project membership', prefix: 'tnpm', kind: 'mixed' },
      { entity: 'organization invitation', prefix: 'tniv', kind: 'random' },
    ],
  },
  {
    code: 'au',
    domain: 'Auth',
    entities: [
      { entity: 'user', prefix: 'auus', kind: 'random' },
      { entity: 'api key record', prefix: 'auak', kind: 'random' },
      { entity: 'email token', prefix: 'auet', kind: 'random' },
      { entity: 'authorization code grant', prefix: 'auac', kind: 'random' },
      { entity: 'access grant', prefix: 'auag', kind: 'random' },
    ],
  },
  {
    code: 'pg',
    domain: 'Playground',
    entities: [
      { entity: 'playground canvas', prefix: 'pgcn', kind: 'random' },
      { entity: 'playground agent', prefix: 'pgag', kind: 'random' },
      { entity: 'agent execution', prefix: 'pgex', kind: 'random' },
      { entity: 'agent execution event', prefix: 'pgev', kind: 'random' },
    ],
  },
  {
    code: 'mc',
    domain: 'MCP',
    entities: [
      { entity: 'mcp server', prefix: 'mcsr', kind: 'random' },
      { entity: 'mcp tool', prefix: 'mcto', kind: 'random' },
      { entity: 'mcp credential', prefix: 'mccr', kind: 'random' },
      { entity: 'mcp access policy', prefix: 'mcpl', kind: 'random' },
      { entity: 'mcp credential audit', prefix: 'mcca', kind: 'random' },
    ],
  },
  {
    code: 'mp',
    domain: 'Model Pricing',
    entities: [
      { entity: 'custom model price', prefix: 'mpmd', kind: 'random' },
      { entity: 'model price override', prefix: 'mpov', kind: 'random' },
      { entity: 'pricing tier', prefix: 'mptr', kind: 'random' },
      { entity: 'tier price', prefix: 'mppr', kind: 'random' },
    ],
  },
  {
    code: 'mt',
    domain: 'Metering',
    entities: [{ entity: 'usage fact', prefix: 'mtus', kind: 'hash' }],
  },
  {
    code: 'ob',
    domain: 'Observability',
    entities: [
      { entity: 'ingest job', prefix: 'obij', kind: 'random' },
      { entity: 'ingest worker', prefix: 'obwk', kind: 'random' },
      { entity: 'dashboard', prefix: 'obdb', kind: 'random' },
      { entity: 'omitted attachment', prefix: 'obom', kind: 'hash' },
      { entity: 'evidence snapshot', prefix: 'obes', kind: 'hash' },
      { entity: 'evidence revision', prefix: 'ober', kind: 'hash' },
    ],
  },
  {
    code: 'wh',
    domain: 'Webhooks',
    entities: [
      { entity: 'webhook endpoint', prefix: 'whep', kind: 'random' },
      { entity: 'webhook delivery', prefix: 'whdl', kind: 'random' },
      { entity: 'webhook event', prefix: 'whev', kind: 'random' },
    ],
  },
  {
    code: 'mm',
    domain: 'Memory',
    entities: [
      { entity: 'memory record', prefix: 'mmem', kind: 'hash' },
      { entity: 'memory rule definition', prefix: 'mmrl', kind: 'hash' },
      { entity: 'memory extraction run', prefix: 'mmrn', kind: 'hash' },
    ],
  },
];
