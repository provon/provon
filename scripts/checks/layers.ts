import { readFileSync } from 'node:fs';
import path from 'node:path';
import { listFiles } from '../tooling/files.js';
import { repositoryRoot } from '../tooling/repository.js';

/**
 * Enforces acyclic, downward-only dependencies between workspace packages.
 *
 * `boundaries.ts` is a denylist: it forbids the edges someone thought to name.
 * That answers "may A import B?" only for pairs already written down, so an
 * edge nobody anticipated is allowed by default — which is how
 * an upward telemetry-to-analysis dependency landed in a repo that otherwise guards
 * its structure carefully. This check inverts the default: every package sits
 * on a layer, an import is legal only if it points strictly downward, and
 * anything else has to be justified in `KNOWN_UPWARD`.
 *
 * The two checks are complements, not duplicates. Layers constrain *direction*
 * between packages. `boundaries.ts` still owns the rules layering cannot
 * express: bans on third-party infrastructure (`hono`, `drizzle-orm`), and
 * "downward but still wrong" edges where a storage adapter reaches past its
 * neutral port into policy that belongs to a higher layer.
 */

/**
 * Packages from lowest layer to highest. A package may import from any strictly
 * lower layer; same-layer and upward imports are violations.
 *
 * Layer assignment follows the responsibility each package's AGENTS.md claims,
 * not the edges that exist today — otherwise the check would ratify whatever
 * shape the code drifted into and could never report anything.
 */
const LAYERS: readonly (readonly string[])[] = [
  // Wire formats and static catalogs. Depend on nothing.
  ['telemetry-schema'],
  // Cross-cutting foundational domains with no downstream domain knowledge.
  ['auth', 'agent-catalog', 'model-pricing', 'connectors', 'rules'],
  // Telemetry: produces the neutral evidence downstream analysis consumes.
  ['observability'],
  // Runtime substrate and orchestration capabilities built on telemetry/substrate.
  // Gateway composes provider routing and pipeline policy; capability domains
  // such as guardrails are inverted behind ports and composed by the API layer.
  ['gateway', 'tenancy', 'playground', 'tasks'],
  // Product capability domains: guardrail detection/decisions, check rule
  // delivery, memory, questions, and the project inbox.
  ['guardrails', 'checks', 'memory', 'questions', 'inbox'],
  // Persistence adapters implementing ports declared by the domains above.
  ['meta-store', 'metering-store', 'telemetry-store'],
  // HTTP API and composition root.
  ['api'],
  // Workbench UI source.
  ['app'],
  // Deployable entrypoints.
  ['cli', 'node-server', 'cloudflare', 'dsh', 'desktop'],
];

interface KnownUpward {
  readonly from: string;
  readonly to: string;
  /** Why it exists and what removes it. */
  readonly reason: string;
}

/**
 * Pre-existing upward edges, grandfathered so a layering fix can land in stages.
 * Each entry is a bug with a known fix, not an approved exception: the check
 * fails if an entry no longer matches a real import, so the list can only
 * shrink. It is currently empty and should stay that way — add an entry only to
 * stage a fix you are actively landing, never to permit a new upward edge.
 */
const KNOWN_UPWARD: readonly KnownUpward[] = [];

const sourceExtensions = ['.ts', '.tsx', '.svelte', '.js', '.mjs', '.cjs'];
const ignoredDirectories = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.svelte-kit',
  '.wrangler',
  '.provon',
]);

/** Where each layered package lives, so entrypoints outside packages/ resolve. */
const packageDirectories = new Map<string, string>([
  ['cli', 'cli'],
  ['node-server', 'services/node-server'],
  ['cloudflare', 'services/cloudflare'],
  ['dsh', 'dsh'],
  ['desktop', 'desktop'],
]);

const layerOf = new Map<string, number>();
LAYERS.forEach((layer, index) => {
  for (const name of layer) {
    if (layerOf.has(name)) throw new Error(`Package "${name}" appears on two layers.`);
    layerOf.set(name, index);
  }
});

const knownUpward = new Map(KNOWN_UPWARD.map((entry) => [`${entry.from} -> ${entry.to}`, entry]));
const usedKnownUpward = new Set<string>();

const violations: string[] = [];

for (const [name, layer] of layerOf) {
  const directory = path.join(repositoryRoot, packageDirectories.get(name) ?? `packages/${name}`);
  const files = listFiles(directory, {
    extensions: sourceExtensions,
    excludeDirectory: (dir) => ignoredDirectories.has(path.basename(dir)),
  });

  for (const file of files) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      const target = importedPackage(line);
      if (target === null || target === name) continue;

      const targetLayer = layerOf.get(target);
      if (targetLayer === undefined) continue;
      if (targetLayer < layer) continue;

      const edge = `${name} -> ${target}`;
      if (knownUpward.has(edge)) {
        usedKnownUpward.add(edge);
        continue;
      }

      const direction = targetLayer === layer ? 'same-layer' : 'upward';
      violations.push(
        `${path.relative(repositoryRoot, file)}:${index + 1} ${direction} import ` +
          `${name}(L${layer}) -> ${target}(L${targetLayer})`,
      );
    }
  }
}

// A grandfathered edge that no longer exists means the fix landed; the entry
// must go, or the list silently licenses a re-import later.
for (const edge of knownUpward.keys()) {
  if (!usedKnownUpward.has(edge)) {
    violations.push(`KNOWN_UPWARD lists "${edge}", but no such import remains. Delete the entry.`);
  }
}

for (const cycle of findCycles()) {
  violations.push(`dependency cycle: ${cycle.join(' -> ')}`);
}

if (violations.length > 0) {
  console.error('Package layering violations found:');
  console.error('(see the LAYERS table in scripts/checks/layers.ts)');
  for (const violation of [...new Set(violations)]) console.error(`- ${violation}`);
  process.exitCode = 1;
} else {
  const grandfathered = KNOWN_UPWARD.length;
  const suffix =
    grandfathered === 0
      ? 'no grandfathered upward edges'
      : `${grandfathered} grandfathered upward edge${grandfathered === 1 ? '' : 's'}`;
  console.log(
    `Package layering OK (${layerOf.size} packages, ${LAYERS.length} layers, ${suffix}).`,
  );
}

/** Returns the workspace package a line imports, or null. Deep paths collapse to the package. */
function importedPackage(line: string): string | null {
  const match =
    /(?:from\s+|import\s*\(\s*|require\s*\(\s*|^\s*import\s+)['"]@provon\/([a-z0-9-]+)/.exec(line);
  return match?.[1] ?? null;
}

/** Check runtime dependency cycles; development dependencies never ship. */
function findCycles(): string[][] {
  const graph = new Map<string, string[]>();
  const names = [...layerOf.keys()];

  for (const name of names) {
    const manifestPath = path.join(
      repositoryRoot,
      packageDirectories.get(name) ?? `packages/${name}`,
      'package.json',
    );
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<
      string,
      Record<string, string> | undefined
    >;
    const dependencies = new Set<string>();
    for (const field of ['dependencies', 'peerDependencies']) {
      for (const dependency of Object.keys(manifest[field] ?? {})) {
        if (!dependency.startsWith('@provon/')) continue;
        const short = dependency.slice('@provon/'.length);
        if (names.includes(short)) dependencies.add(short);
      }
    }
    graph.set(name, [...dependencies]);
  }

  const cycles: string[][] = [];
  const seen = new Set<string>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const visited = new Set<string>();

  for (const name of names) visit(name);
  return cycles;

  function visit(name: string): void {
    if (onStack.has(name)) {
      const cycle = [...stack.slice(stack.indexOf(name)), name];
      // Normalize rotation so one cycle is not reported once per member.
      const key = [...cycle.slice(0, -1)].sort().join('|');
      if (!seen.has(key)) {
        seen.add(key);
        cycles.push(cycle);
      }
      return;
    }
    if (visited.has(name)) return;
    visited.add(name);
    stack.push(name);
    onStack.add(name);
    for (const next of graph.get(name) ?? []) visit(next);
    onStack.delete(name);
    stack.pop();
  }
}
