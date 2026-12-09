import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { parse, stringify } from 'smol-toml';
import { componentOrigin, placeholder } from './origins.js';
import { workbenchBuildEnvironment } from './workbench-build-environment.js';

/**
 * Release graph, resource-file rendering and shared process helpers.
 *
 * The graph (`graph.json`) declares every deployable component, its example
 * Wrangler template and validation budgets; `renderConfig` projects that graph
 * plus the ignored local resource coordinates into `release/configs/*.toml`.
 * Resource IDs are never hard-coded here; missing or foreign coordinates surface
 * as render errors instead of being published.
 */

export type ComponentKind =
  | 'worker'
  | 'container-backing-warehouse'
  | 'container'
  | 'pages'
  | 'archive';

export interface ReleaseResource {
  id: string;
  kind: 'd1' | 'r2' | 'queue' | 'kv';
  baseName: string;
}

export interface ComponentValidation {
  gzipKiB?: number;
  forbiddenInputs?: readonly string[];
  forbiddenInputPatterns?: readonly string[];
}

export interface ContainerSource {
  kind: 'self' | 'sibling-public';
  dockerfile: string;
  contextDir: string;
  managedBy?: string;
}

export interface ReleaseComponent {
  id: string;
  kind: ComponentKind;
  baseName: string;
  configTemplate?: string;
  dependsOn?: readonly string[];
  queueRoles?: Record<string, string>;
  validation?: ComponentValidation;
  source?: ContainerSource;
}

export interface ReleaseGraph {
  schemaVersion: number;
  release: { product: string };
  naming: { profile?: string };
  resources?: ReleaseResource[];
  components: ReleaseComponent[];
}

export interface DatabaseBindingRef {
  name: string;
  id?: string;
}

export interface KvBindingRef {
  binding: string;
  id?: string;
}

export interface R2BucketRef {
  accountId?: string;
  bucket: string;
}

/** Shape of the ignored `resources.local.json` coordinates file. */
export interface ResourcesFile {
  accountId?: string;
  routes?: Record<string, unknown>;
  databases?: DatabaseBindingRef[];
  kv?: KvBindingRef[];
  r2?: R2BucketRef[];
  // Deliberately ignored local image metadata; the pinned image comes only from
  // container-lock.json. Present here so test doubles can mirror its shape.
  image?: { reference?: string | null; digest?: string | null };
}

export interface QueueBinding {
  binding: string;
  queue: string;
  dead_letter_queue?: string;
}

export interface QueueConfig {
  producers?: QueueBinding[];
  consumers?: QueueBinding[];
}

export interface D1Binding {
  binding: string;
  database_name: string;
  database_id?: string;
  migrations_dir?: string;
}

export interface KvNamespaceBinding {
  binding: string;
  id?: string;
}

export interface R2BucketBinding {
  binding: string;
  bucket_name: string;
}

export interface ServiceBinding {
  binding: string;
  service: string;
}

export interface DurableObjectBinding {
  name: string;
  type: string;
  script_name?: string;
  class_name?: string;
}

export interface ContainerBinding {
  name: string;
  image?: string;
}

export interface TomlRule {
  type: string;
  globs: string[];
  fallthrough: boolean;
}

/** Subset of a Wrangler TOML document mutated by the renderer. */
export interface WranglerToml {
  name?: string;
  main?: string;
  account_id?: string;
  vars?: Record<string, string>;
  routes?: unknown;
  dev?: unknown;
  d1_databases?: D1Binding[];
  kv_namespaces?: KvNamespaceBinding[];
  r2_buckets?: R2BucketBinding[];
  services?: ServiceBinding[];
  durable_objects?: { bindings?: DurableObjectBinding[] };
  queues?: QueueConfig;
  containers?: ContainerBinding[];
  pages_build_output_dir?: string;
  no_bundle?: boolean;
  find_additional_modules?: boolean;
  rules?: TomlRule[];
}

export interface RenderedConfig {
  file: string;
  data: WranglerToml;
  errors: string[];
}

export interface RenderOptions {
  compiled?: boolean;
  strict?: boolean;
}

export interface RunOptions {
  input?: string;
  env?: NodeJS.ProcessEnv;
}

export function graph(root: string): ReleaseGraph {
  return JSON.parse(
    fs.readFileSync(path.join(root, 'scripts/release/graph.json'), 'utf8'),
  ) as ReleaseGraph;
}

export function loadResources(root: string, file = 'resources.local.json'): ResourcesFile {
  const target = path.resolve(root, file);
  return fs.existsSync(target)
    ? (JSON.parse(fs.readFileSync(target, 'utf8')) as ResourcesFile)
    : {};
}

export function profileName(g: ReleaseGraph, name?: string): string {
  return g.naming?.profile === 'demo' &&
    name?.startsWith('provon-') &&
    !name.startsWith('provon-demo-')
    ? 'provon-demo-' + name.slice(7)
    : (name ?? '');
}

export function configPaths(
  root: string,
  g: ReleaseGraph,
): Array<{ component: ReleaseComponent; file: string }> {
  return g.components
    .filter((c) => c.configTemplate && c.kind !== 'archive')
    .map((c) => ({ component: c, file: path.join(root, c.configTemplate!) }));
}

export function renderConfig(
  root: string,
  g: ReleaseGraph,
  component: ReleaseComponent,
  resources: ResourcesFile,
  { compiled = false, strict = false }: RenderOptions = {},
): RenderedConfig {
  const source = path.join(root, component.configTemplate!);
  const data = parse(fs.readFileSync(source, 'utf8')) as WranglerToml;
  const errors: string[] = [];
  const expectedName = profileName(g, component.baseName);
  data.name = expectedName;
  // Worker vars are declared in the tracked Wrangler templates. Resources carry
  // coordinates only; reject both legacy var buckets so stale files fail loudly.
  const legacyVars = (resources as Record<string, unknown>).vars as
    | Record<string, string>
    | undefined;
  if (legacyVars && Object.keys(legacyVars).length > 0) {
    errors.push('resources.vars is not supported; declare Worker vars in the Wrangler templates');
  }
  const legacyWorkerVars = (resources as Record<string, unknown>).workerVars as
    | Record<string, Record<string, string>>
    | undefined;
  if (legacyWorkerVars && Object.keys(legacyWorkerVars).length > 0) {
    errors.push(
      'resources.workerVars is not supported; declare Worker vars in the Wrangler templates',
    );
  }
  const legacyOrigins = (resources as Record<string, unknown>).origins as
    | Record<string, string>
    | undefined;
  if (legacyOrigins && Object.keys(legacyOrigins).length > 0) {
    errors.push(
      'resources.origins is not supported; declare origins through Wrangler routes and template URLs',
    );
  }
  data.vars = { ...(data.vars ?? {}) };
  // The Basin SQL account is the Cloudflare account: derive it for Workers that
  // declare the placeholder, unless a per-Worker override supplies another one.
  if (
    resources.accountId &&
    'PROVON_BASIN_SQL_ACCOUNT_ID' in data.vars &&
    placeholder(data.vars.PROVON_BASIN_SQL_ACCOUNT_ID)
  ) {
    data.vars.PROVON_BASIN_SQL_ACCOUNT_ID = resources.accountId;
  }
  // Account-scoped Catalog and R2 coordinates derive from the same Cloudflare
  // account so the tracked templates never expose a real account ID.
  if (resources.accountId) {
    for (const key of [
      'PROVON_BASIN_CATALOG_URI',
      'PROVON_BASIN_CATALOG_WAREHOUSE',
      'PROVON_R2_OBJECT_ENDPOINT',
    ]) {
      const value = data.vars[key];
      if (typeof value === 'string')
        data.vars[key] = value.replaceAll('replace-with-account-id', resources.accountId);
    }
  }
  if (resources.accountId && component.kind !== 'pages') data.account_id = resources.accountId;
  // Public origins derive from the tracked custom-domain routes and template
  // URLs. An explicit template value wins; empty values fail closed when no
  // custom domain is declared.
  if (component.id === 'api' && placeholder(data.vars.PROVON_AUTH_ORIGIN))
    data.vars.PROVON_AUTH_ORIGIN = componentOrigin(root, g, 'api');
  if (component.id === 'api' && g.naming.profile === 'demo') {
    data.vars.PROVON_AUTH_SESSION_COOKIE_NAME = '__Secure-provon-demo.session-token';
  }
  if (component.id === 'mcp' && placeholder(data.vars.PROVON_MCP_PUBLIC_ORIGINS))
    data.vars.PROVON_MCP_PUBLIC_ORIGINS = componentOrigin(root, g, 'mcp');
  if (component.kind === 'pages') {
    const pageEnv = workbenchBuildEnvironment(root, g);
    data.vars = {
      PROVON_API_ORIGIN: pageEnv.PROVON_API_ORIGIN!,
      PROVON_DASHBOARD_DEFAULT_TIME_RANGE: pageEnv.PROVON_DASHBOARD_DEFAULT_TIME_RANGE!,
      PROVON_SIGN_IN_NOTICE: pageEnv.PROVON_SIGN_IN_NOTICE!,
      PROVON_SIGN_IN_PREFILL: pageEnv.PROVON_SIGN_IN_PREFILL!,
    };
  }
  if (resources.routes?.[component.id]) data.routes = resources.routes[component.id];
  delete data.dev;
  // Render every config (including Pages) into release/configs; release/pages/
  // holds only pinned build output so its hashes stay immutable across renders.
  const out = path.join(root, 'release/configs', `${component.id}.toml`);
  if (data.main)
    data.main = path.relative(path.dirname(out), path.resolve(path.dirname(source), data.main));
  if (compiled && component.kind !== 'pages') {
    const entry = path.join(root, 'release/workers', component.id, 'entry.js');
    if (!fs.existsSync(entry)) errors.push(`missing built worker ${component.id}`);
    data.main = path.relative(path.dirname(out), entry);
    data.no_bundle = true;
    data.find_additional_modules = true;
    data.rules = [
      { type: 'ESModule', globs: ['**/*.js'], fallthrough: true },
      { type: 'CompiledWasm', globs: ['**/*.wasm'], fallthrough: true },
    ];
  }
  for (const db of data.d1_databases ?? []) {
    db.database_name = profileName(g, db.database_name);
    const recorded = (resources.databases ?? []).find((x) => x.name === db.database_name);
    db.database_id = recorded?.id ?? db.database_id;
    if (placeholder(db.database_id)) errors.push(`unconfigured D1 ${db.database_name}`);
    if (db.migrations_dir)
      db.migrations_dir = path.relative(
        path.dirname(out),
        path.resolve(path.dirname(source), db.migrations_dir),
      );
  }
  for (const kv of data.kv_namespaces ?? []) {
    const record = (resources.kv ?? []).find((x) => x.binding === kv.binding);
    kv.id = record?.id ?? kv.id;
    if (placeholder(kv.id)) errors.push(`unconfigured KV ${kv.binding}`);
  }
  for (const r2 of data.r2_buckets ?? []) r2.bucket_name = profileName(g, r2.bucket_name);
  for (const svc of data.services ?? []) svc.service = profileName(g, svc.service);
  for (const ref of data.durable_objects?.bindings ?? [])
    if (ref.script_name) ref.script_name = profileName(g, ref.script_name);
  for (const role of ['producers', 'consumers'])
    for (const queue of data.queues?.[role as 'producers' | 'consumers'] ?? []) {
      queue.queue = profileName(g, queue.queue);
      if (queue.dead_letter_queue)
        queue.dead_letter_queue = profileName(g, queue.dead_letter_queue);
    }
  if (
    component.id === 'telemetry-pipeline' &&
    (!component.queueRoles ||
      Object.keys(component.queueRoles).sort().join(',') !==
        'gateway-telemetry,ingest,telemetry-summary')
  ) {
    throw new Error(
      'telemetry-pipeline requires ingest, gateway-telemetry and telemetry-summary queue roles',
    );
  }
  if (component.queueRoles) {
    const mapping: Record<string, string> = {};
    for (const [role, resourceId] of Object.entries(component.queueRoles)) {
      const resource = g.resources?.find((item) => item.id === resourceId && item.kind === 'queue');
      if (!resource) throw new Error(`unknown queue resource ${resourceId}`);
      mapping[role] = profileName(g, resource.baseName);
    }
    const consumers = data.queues?.consumers ?? [];
    const values = Object.values(mapping);
    if (
      new Set(values).size !== values.length ||
      consumers.length !== values.length ||
      values.some((name) => !consumers.some((queue) => queue.queue === name))
    ) {
      throw new Error(`queue roles do not match consumers for ${component.id}`);
    }
    data.vars.PROVON_TELEMETRY_QUEUE_NAMES = JSON.stringify(mapping);
  }
  if (data.vars.PROVON_BASIN_SQL_BUCKET)
    data.vars.PROVON_BASIN_SQL_BUCKET = profileName(g, data.vars.PROVON_BASIN_SQL_BUCKET);
  if (data.vars.PROVON_BASIN_SQL_NAMESPACE)
    data.vars.PROVON_BASIN_SQL_NAMESPACE = g.naming.profile === 'demo' ? 'provon-demo' : 'provon';
  for (const container of data.containers ?? []) {
    container.name = profileName(g, container.name);
    // The container lock file is the single authoritative image record; local
    // metadata blocks are never consumed as a publish pin or null-lock override.
    const image = JSON.parse(
      fs.readFileSync(path.join(root, 'scripts/release/container-lock.json'), 'utf8'),
    ) as { image?: { reference?: string | null; digest?: string | null } };
    if (image.image?.reference && image.image?.digest)
      container.image = image.image.reference.split('@')[0] + '@' + image.image.digest;
    if (
      image.image?.reference &&
      !image.image.reference
        .split('/')
        .at(-1)!
        .startsWith(profileName(g, 'provon-telemetry-warehouse-executor'))
    )
      errors.push('container image belongs to another version');
    if (
      !image.image?.digest ||
      !/^sha256:[a-f0-9]{64}$/.test(image.image.digest) ||
      placeholder(container.image)
    )
      errors.push('container image must be pinned to a real digest');
  }
  if (component.kind === 'pages') data.pages_build_output_dir = '../pages';
  const names = new Set(
    [...g.components, ...(g.resources ?? [])].map((c) => profileName(g, c.baseName)),
  );
  for (const s of data.services ?? [])
    if (!names.has(s.service)) errors.push(`unknown service ${s.service}`);
  for (const q of [...(data.queues?.producers ?? []), ...(data.queues?.consumers ?? [])])
    if (!names.has(q.queue)) errors.push(`unknown queue ${q.queue}`);
  for (const ref of data.durable_objects?.bindings ?? [])
    if (ref.script_name && !names.has(ref.script_name))
      errors.push(`unknown DO owner ${ref.script_name}`);
  for (const q of data.queues?.consumers ?? [])
    if (q.dead_letter_queue && !names.has(q.dead_letter_queue))
      errors.push(`unknown DLQ ${q.dead_letter_queue}`);
  for (const db of data.d1_databases ?? [])
    if (db.migrations_dir && !fs.existsSync(path.resolve(path.dirname(out), db.migrations_dir)))
      errors.push(`missing migrations for ${db.database_name}`);
  if (data.vars?.PROVON_TELEMETRY_BACKEND) {
    const vars = data.vars;
    if (placeholder(vars.PROVON_BASIN_SQL_ACCOUNT_ID))
      errors.push('unconfigured Basin SQL account');
    if (!names.has(vars.PROVON_BASIN_SQL_BUCKET ?? ''))
      errors.push('Basin SQL bucket is not owned by this version');
  }
  if (data.containers?.length) {
    for (const key of [
      'PROVON_BASIN_CATALOG_URI',
      'PROVON_BASIN_CATALOG_WAREHOUSE',
      'PROVON_R2_OBJECT_ENDPOINT',
    ])
      if (placeholder(data.vars[key])) errors.push(`unconfigured ${key}`);
    const bucket = profileName(g, 'provon-telemetry');
    if (!data.vars.PROVON_BASIN_CATALOG_URI?.endsWith('/' + bucket))
      errors.push('catalog bucket belongs to another version');
  }
  if (component.kind === 'pages' && placeholder(data.vars.PROVON_API_ORIGIN))
    errors.push('unconfigured Pages API origin');
  if (component.id === 'mcp' && placeholder(data.vars.PROVON_MCP_PUBLIC_ORIGINS))
    errors.push('unconfigured MCP public origin');
  if (component.id === 'api' && placeholder(data.vars.PROVON_AUTH_ORIGIN))
    errors.push('unconfigured API auth origin');
  if (strict && errors.length) throw new Error(errors.join('; '));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, stringify(data));
  return { file: out, data, errors };
}

export function sha(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/**
 * Health-probe path for a component's public origin. `pages` has no health path
 * (the origin itself is the static site). Internal/binding-only workers that
 * carry no public trigger have no origin and are planned as `internal` instead.
 */
export function verifyHealthPath(
  componentId: string,
  kind: ComponentKind,
  profile?: string,
): string | null {
  if (kind === 'pages') return null;
  if (componentId === 'api') return profile === 'saas' ? '/saas/healthz' : '/healthz';
  if (componentId === 'gateway') return profile === 'saas' ? '/saas/gateway/healthz' : '/healthz';
  if (componentId === 'telemetry-warehouse') return '/health';
  return '/healthz';
}

/**
 * What the demo release hook should seed after the API worker is live.
 * - `none`: not the demo profile, or not the api target — never seed.
 * - `skip`: caller passed --skip-seed (updates to an existing demo) — skip both
 *   identity and telemetry seeding.
 * - `identity` / `identity-telemetry*`: fresh demo onboarding defaults.
 */
export type DemoSeedAction =
  | 'none'
  | 'skip'
  | 'identity'
  | 'identity-telemetry-preview'
  | 'identity-telemetry';

export function decideDemoSeed(
  profile: string | undefined,
  targetId: string,
  args: readonly string[],
): DemoSeedAction {
  if (profile !== 'demo' || targetId !== 'api') return 'none';
  if (args.includes('--skip-seed')) return 'skip';
  if (args.includes('--telemetry-preview')) return 'identity-telemetry-preview';
  if (args.includes('--telemetry')) return 'identity-telemetry';
  return 'identity';
}

export interface VerifyProbe {
  id: string;
  url: string;
}

export interface VerifyPlan {
  /** Targets with a configured public origin that must be HTTP health-probed. */
  probes: VerifyProbe[];
  /** Targets with no public origin (binding-only); not externally probeable. */
  internal: string[];
}

/**
 * Split deployables into externally health-probeable targets and internal,
 * no-public-origin targets. A missing origin is treated as an expected internal
 * target (not a silent pass and not a fatal config error): internal workers are
 * reached only via service bindings, never over public HTTP.
 */
export function planVerifyProbes(
  components: readonly ReleaseComponent[],
  origins: Record<string, string>,
  profile?: string,
): VerifyPlan {
  const probes: VerifyProbe[] = [];
  const internal: string[] = [];
  for (const c of components) {
    const origin = origins[c.id];
    if (!origin) {
      internal.push(c.id);
      continue;
    }
    const path = verifyHealthPath(c.id, c.kind, profile);
    probes.push({ id: c.id, url: path ? new URL(path, origin).href : origin });
  }
  return { probes, internal };
}

/**
 * A verify run is blocked when any externally probed target failed OR any
 * target could not be externally verified (internal, no public origin). Internal
 * workers are binding-only; "not probed" is treated as UNVERIFIED, never as a
 * silent pass.
 */
export function verifyIsBlocked(plan: VerifyPlan, failedProbeIds: readonly string[]): boolean {
  return failedProbeIds.length > 0 || plan.internal.length > 0;
}

export function run(root: string, argv: string[], { input, env }: RunOptions = {}): void {
  const result = spawnSync(argv[0]!, argv.slice(1), {
    cwd: root,
    shell: false,
    encoding: 'utf8',
    input,
    env: env ? { ...process.env, ...env } : process.env,
    stdio: input === undefined ? 'inherit' : ['pipe', 'inherit', 'inherit'],
  });
  if (result.status !== 0) throw new Error(`command failed (${result.status}): ${argv.join(' ')}`);
}

export function wrangler(root: string, args: string[], options?: RunOptions): void {
  return run(root, ['corepack', 'pnpm', 'exec', 'wrangler', ...args], options);
}

export function order(g: ReleaseGraph, only: string[] = []): ReleaseComponent[] {
  const found = new Set<string>();
  const visiting = new Set<string>();
  const result: ReleaseComponent[] = [];
  function visit(id: string): void {
    if (found.has(id)) return;
    const c = g.components.find((component) => component.id === id);
    if (!c) throw new Error(`unknown component ${id}`);
    if (visiting.has(id)) throw new Error(`release dependency cycle at ${id}`);
    visiting.add(id);
    for (const dep of c.dependsOn ?? []) if (dep.startsWith('component:')) visit(dep.slice(10));
    visiting.delete(id);
    found.add(id);
    result.push(c);
  }
  for (const id of only.length
    ? only
    : g.components
        .filter((c) => ['worker', 'container-backing-warehouse', 'pages'].includes(c.kind))
        .map((c) => c.id))
    visit(id);
  return result.filter((c) => ['worker', 'container-backing-warehouse', 'pages'].includes(c.kind));
}

export interface ResourceInventory {
  names: string[];
  ids: string[];
  r2: string[];
  kv: string[];
}

export function inventory(root: string): ResourceInventory {
  const g = graph(root);
  const data = loadResources(root);
  return {
    names: [...g.components, ...(g.resources ?? [])].map(
      (x) => `${x.kind}:${profileName(g, x.baseName)}`,
    ),
    ids: (data.databases ?? []).filter((x) => !placeholder(x.id)).map((x) => x.id!),
    r2: (data.r2 ?? []).map((x) => `${x.accountId ?? data.accountId ?? ''}/${x.bucket}`),
    kv: (data.kv ?? []).filter((x) => !placeholder(x.id)).map((x) => x.id!),
  };
}
