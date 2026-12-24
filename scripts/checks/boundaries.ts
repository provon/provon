import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { repositoryRoot } from '../tooling/repository.js';
import { isTestSource, sourceImportSpecifiers } from '../tooling/test-boundaries.js';

const root = repositoryRoot;

interface BoundaryZone {
  name: string;
  dir: string;
  includeDirs?: readonly string[];
  forbidden: readonly string[];
}

const zones: BoundaryZone[] = [
  {
    name: '@provon/guardrails',
    dir: 'packages/guardrails',
    forbidden: [
      '@provon/gateway',
      '@provon/auth',
      '@provon/observability',
      '@provon/meta-store',
      '@provon/telemetry-store',
      '@provon/metering-store',
      '@provon/cloudflare',
      'node:fs',
      'node:http',
    ],
  },
  {
    name: '@provon/api Guardrails integration',
    dir: 'packages/api',
    forbidden: [
      '@provon/guardrails/rules/injection',
      '@provon/guardrails/rules/semantic/check',
      '@provon/guardrails/rules/semantic/policy-check',
      '@provon/guardrails/rules/semantic/model-checker',
      '@provon/guardrails/rules/semantic/cached-checker',
      '@provon/guardrails/rules/content-safety',
      '@provon/guardrails/sensitive/evaluate',
      '@provon/guardrails/sensitive/matches',
      '@provon/guardrails/checks',
      '@provon/guardrails/check-types',
      '@provon/guardrails/match-check',
      '@provon/guardrails/scan-input',
    ],
  },
  {
    name: '@provon/domain-packages',
    dir: 'packages',
    includeDirs: [
      'packages/gateway',
      'packages/guardrails',
      'packages/diagnostics',
      'packages/model-pricing',
      'packages/observability',
      'packages/tenancy',
    ],
    forbidden: [
      'hono',
      'drizzle-orm',
      '@sveltejs/kit',
      '@provon/api',
      '@provon/app',
      '@provon/node-server',
    ],
  },
  {
    name: '@provon/observability',
    dir: 'packages/observability',
    forbidden: ['@provon/cli', '@provon/diagnostics'],
  },
  {
    name: '@provon/metering-store',
    dir: 'packages/metering-store',
    forbidden: [
      'hono',
      '@sveltejs/kit',
      '@provon/api',
      '@provon/app',
      '@provon/meta-store',
      '@provon/node-server',
      '@provon/telemetry-store',
    ],
  },
  {
    name: '@provon/telemetry-store',
    dir: 'packages/telemetry-store',
    forbidden: ['@provon/diagnostics'],
  },
  {
    name: '@provon/meta-store',
    dir: 'packages/meta-store',
    forbidden: [
      'hono',
      '@sveltejs/kit',
      '@provon/api',
      '@provon/app',
      '@provon/node-server',
      // Persistence stores raw capability documents; guardrail config/rule
      // normalization belongs to the API mapping layer.
      '@provon/guardrails',
    ],
  },
  {
    /**
     * The API owns the HTTP API, not the persistence engine. It composes
     * adapters from `@provon/meta-store` through ports, so it has no reason to
     * build queries itself: a `drizzle-orm` import here means a route or service
     * is reaching past the port it was given, and a `@provon/meta-store/schema`
     * import means it is depending on table shape rather than on a contract.
     * Both are how naked SQL previously leaked into the auth provider adapter.
     */
    name: '@provon/api',
    dir: 'packages/api',
    forbidden: ['drizzle-orm', '@provon/meta-store/schema', '@provon/app'],
  },
  {
    name: '@provon/app',
    dir: 'packages/app',
    forbidden: [
      '@provon/meta-store',
      '@provon/metering-store',
      '@libsql/client',
      'drizzle-orm',
      '@auth/core',
      '@sveltejs/adapter-node',
      '@sveltejs/adapter-static',
    ],
  },
  {
    name: '@provon/cli-entrypoint',
    dir: 'cli',
    forbidden: ['@provon/node-server', '@provon/cloudflare'],
  },
  {
    name: '@provon/desktop-entrypoint',
    dir: 'desktop',
    forbidden: ['@provon/node-server', '@provon/cloudflare'],
  },
  {
    name: '@provon/node-server-entrypoint',
    dir: 'services/node-server',
    forbidden: ['@provon/cli', '@provon/cloudflare'],
  },
  {
    name: '@provon/cloudflare-entrypoint',
    dir: 'services/cloudflare',
    forbidden: ['@provon/cli', '@provon/node-server'],
  },
];

const sourceExtensions = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs']);
const packageDependencyFields = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
];
const ignoredDirectories = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.svelte-kit',
  '.wrangler',
  '.provon',
]);

const violations: string[] = [];

for (const zone of zones) {
  const dirs = zone.includeDirs ?? [zone.dir];
  for (const dir of dirs) {
    const absoluteDir = path.join(root, dir);
    checkPackageDependencies(zone, path.join(absoluteDir, 'package.json'));
    walk(absoluteDir, (file) => checkSourceImports(zone, file));
  }
}

const nodeServerForbiddenDirectoryDependencies = new Map<string, ReadonlySet<string>>([
  ['background', new Set(['composition', 'transport'])],
  ['config', new Set(['background', 'composition', 'platform', 'transport'])],
  ['platform', new Set(['background', 'composition', 'transport'])],
  ['transport', new Set(['background', 'composition', 'platform'])],
]);

checkNodeServerDirectoryBoundaries();
checkTranscriptModuleBoundaries();
checkGuardrailModuleBoundaries();
checkGuardrailRuleLayout();
checkApiLayerBoundaries();
checkClientApiRuntimeBoundaries();

function checkGuardrailModuleBoundaries(): void {
  const sourceRoot = path.join(root, 'packages/guardrails/src');
  const graph = new Map<string, Set<string>>();
  const manifest = JSON.parse(
    readFileSync(path.join(root, 'packages/guardrails/package.json'), 'utf8'),
  ) as {
    exports: Record<string, unknown>;
  };
  const exported = new Set(Object.keys(manifest.exports).map((entry) => entry.slice(2)));
  walk(path.join(root, 'packages'), (file) => {
    if (!sourceExtensions.has(path.extname(file)) || file.startsWith(`${sourceRoot}${path.sep}`))
      return;
    for (const specifier of sourceImportSpecifiers(relative(file), readFileSync(file, 'utf8'))) {
      const prefix = '@provon/guardrails/';
      if (specifier.startsWith(prefix) && !exported.has(specifier.slice(prefix.length))) {
        violations.push(`${relative(file)} imports unexported guardrail module ${specifier}`);
      }
      const target = specifier.startsWith('.') ? resolveRelativeSource(file, specifier) : null;
      if (target?.startsWith(`${sourceRoot}${path.sep}`) && !isTestSource(file)) {
        violations.push(
          `${relative(file)} bypasses guardrail package exports through ${specifier}`,
        );
      }
    }
  });
  walk(sourceRoot, (file) => {
    if (!sourceExtensions.has(path.extname(file)) || isTestSource(file)) return;
    const source = path.relative(sourceRoot, file);
    for (const specifier of sourceImportSpecifiers(relative(file), readFileSync(file, 'utf8'))) {
      if (
        source === 'types.ts' &&
        specifier !== '@provon/telemetry-schema' &&
        specifier !== '@provon/agent-catalog'
      ) {
        violations.push(`guardrail types must not depend on implementation: ${specifier}`);
      }
      const target = specifier.startsWith('.') ? resolveRelativeSource(file, specifier) : null;
      if (!target?.startsWith(`${sourceRoot}${path.sep}`)) continue;
      const destination = path.relative(sourceRoot, target);
      const dependencies = graph.get(source) ?? new Set<string>();
      dependencies.add(destination);
      graph.set(source, dependencies);
      if (source === 'catalog.ts' && !['types.ts', 'rule-params.ts'].includes(destination)) {
        violations.push(`guardrail catalog must not depend on ${destination}`);
      }
      if (
        ['input.ts', 'output-review.ts', 'dry-run.ts'].includes(source) &&
        destination.includes('/')
      ) {
        const allowed = new Set([
          'sensitive/pseudonym.ts',
          'sensitive/redaction-tokens.ts',
          'rules/system-prompt-leak/system-prompt.ts',
        ]);
        if (!allowed.has(destination))
          violations.push(
            `${relative(file)} imports rule behavior ${destination} instead of prepared checks`,
          );
      }
      if (
        ['check-types.ts', 'stream-types.ts'].includes(source) &&
        /(?:^|\n)import(?! type\b)/.test(readFileSync(file, 'utf8'))
      ) {
        violations.push(`${relative(file)} must contain type-only dependencies`);
      }
      const sourceOwner = ruleOwner(source);
      const destinationOwner = ruleOwner(destination);
      if (
        source.includes(path.sep) &&
        destination.endsWith(`${path.sep}check.ts`) &&
        sourceOwner !== destinationOwner
      ) {
        violations.push(`${relative(file)} must not import another rule's check ${destination}`);
      }
      if (source.includes('/')) {
        if (
          ['input.ts', 'output-review.ts', 'output-scanner.ts', 'dry-run.ts', 'checks.ts'].includes(
            destination,
          )
        ) {
          violations.push(
            `${relative(file)} must not depend on guardrail orchestration ${destination}`,
          );
        }
      }
    }
  });
  for (const cycle of findDirectedCycles(graph)) {
    violations.push(`guardrail module cycle (including types): ${cycle.join(' -> ')}`);
  }
}

/**
 * Rule modules live two levels deep (`rules/<rule>/`); capability modules such
 * as `sensitive/` stay at the source root and own no rule entry.
 */
function ruleOwner(modulePath: string): string {
  const [first, second] = modulePath.split(path.sep);
  return first === 'rules' && second ? `rules${path.sep}${second}` : (first ?? '');
}

/**
 * The rules/ subtree and the checks.ts registry form one closed set: every
 * on-disk rule directory exposes check.ts and is registered, every registered
 * rule exists on disk, and no check.ts entry poses as a rule outside rules/.
 */
function checkGuardrailRuleLayout(): void {
  const sourceRoot = path.join(root, 'packages/guardrails/src');
  const rulesRoot = path.join(sourceRoot, 'rules');
  const ruleDirectories = readdirSync(rulesRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

  for (const rule of ruleDirectories) {
    let checkStat;
    try {
      checkStat = statSync(path.join(rulesRoot, rule, 'check.ts'));
    } catch {
      checkStat = undefined;
    }
    if (!checkStat?.isFile()) {
      violations.push(`guardrail rule rules/${rule} must expose check.ts`);
    }
  }

  walk(sourceRoot, (file) => {
    if (path.basename(file) !== 'check.ts' || !sourceExtensions.has(path.extname(file))) return;
    const parts = path.relative(sourceRoot, file).split(path.sep);
    const isRuleEntry = parts.length === 3 && parts[0] === 'rules' && parts[2] === 'check.ts';
    if (!isRuleEntry) {
      violations.push(`${relative(file)} must live under rules/<rule>/check.ts`);
    }
  });

  const registry = readFileSync(path.join(sourceRoot, 'checks.ts'), 'utf8');
  const registered = new Set(
    [...registry.matchAll(/from '\.\/rules\/([^/]+)\/check\.js'/g)].map((match) => match[1]!),
  );
  for (const rule of ruleDirectories) {
    if (!registered.has(rule)) {
      violations.push(`guardrail rule rules/${rule} is not registered in checks.ts`);
    }
  }
  for (const rule of registered) {
    if (!ruleDirectories.includes(rule)) {
      violations.push(`checks.ts registers missing guardrail rule rules/${rule}`);
    }
  }
}

/**
 * Enforces the `packages/api` internal split described in the root AGENTS.md
 * section "API internal layering and naming":
 *
 * - `service`/`command` modules are the use-case ring and must not depend on
 *   Hono or the `src/http` framework layer.
 * - A value Hono import constructs the HTTP application, so it is only legal
 *   in route modules (`routes.ts`, `*-routes.ts`, `*-route.ts`, or a `routes/`
 *   directory) and under `src/http`. Type-only Hono imports (e.g. `Context`)
 *   stay allowed in wire-parsing adapters such as `inputs.ts`.
 */
function checkApiLayerBoundaries(): void {
  const apiSrc = path.join(root, 'packages', 'api', 'src');
  if (!existsSync(apiSrc)) return;

  const applicationModule =
    /^(?:services?|[A-Za-z0-9][A-Za-z0-9-]*-services?|[A-Za-z0-9][A-Za-z0-9-]*-command)\.ts$/;
  const routeModule = /^(?:routes?|[A-Za-z0-9][A-Za-z0-9-]*-routes?)\.ts$/;
  const httpRoot = path.join(apiSrc, 'http');

  walk(apiSrc, (file) => {
    if (!sourceExtensions.has(path.extname(file)) || isTestSource(file)) return;
    const relativeToApi = path.relative(apiSrc, file);
    const base = path.basename(file);
    const contents = readFileSync(file, 'utf8');

    if (applicationModule.test(base)) {
      for (const specifier of sourceImportSpecifiers(relative(file), contents)) {
        if (specifier === 'hono' || specifier.startsWith('hono/')) {
          violations.push(
            `${relative(file)} application module must not import hono; move HTTP handling to a routes module`,
          );
        }
        if (specifier === '@provon/api/http' || specifier.startsWith('@provon/api/http/')) {
          violations.push(
            `${relative(file)} application module must not import the HTTP framework layer (${specifier})`,
          );
        }
        if (specifier.startsWith('.')) {
          const target = resolveRelativeSource(file, specifier);
          if (target && target.startsWith(`${httpRoot}${path.sep}`)) {
            violations.push(
              `${relative(file)} application module must not import HTTP framework module ${specifier}`,
            );
          }
        }
      }
    }

    const isRouteModule =
      routeModule.test(base) ||
      relativeToApi.split(path.sep).includes('routes') ||
      file.startsWith(`${httpRoot}${path.sep}`);
    if (isRouteModule) return;

    for (const line of findHonoValueImportLines(file, contents)) {
      violations.push(
        `${relative(file)}:${line} constructs Hono outside a route module or src/http; name it routes.ts/*-routes.ts/*-route.ts or move it`,
      );
    }
  });
}

/**
 * Returns the 1-based lines of value bindings named `Hono` imported from
 * `hono`. Only value bindings can construct the HTTP application; `import
 * type` and inline `type` modifiers are erased and must not count. AST
 * inspection stays accurate for multi-line imports and mixed type/value
 * specifiers, which a per-line regular expression cannot handle.
 */
function findHonoValueImportLines(file: string, contents: string): number[] {
  const sourceFile = ts.createSourceFile(
    file,
    contents,
    ts.ScriptTarget.Latest,
    true,
    path.extname(file) === '.tsx' ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const lines: number[] = [];
  const lineOf = (node: ts.Node): number =>
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

  const visit = (node: ts.Node): void => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === 'hono' &&
      node.importClause &&
      !node.importClause.isTypeOnly
    ) {
      const clause = node.importClause;
      if (clause.name) lines.push(lineOf(clause.name));
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) {
        if (bindings.name.text === 'Hono') lines.push(lineOf(bindings.name));
      } else if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          if (element.isTypeOnly) continue;
          const importedName = element.propertyName?.text ?? element.name.text;
          if (importedName === 'Hono') lines.push(lineOf(element.name));
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return lines;
}

/**
 * CLI and the Workbench UI are API *clients*. They may consume wire types from
 * `@provon/api` while the DTOs are being sunk into domain packages, but they
 * must never take a runtime value (constant, function, class, route factory)
 * from the server package: that drags Hono/AuthJS/MCP server code into the
 * CLI and browser/tooling graphs. Shared runtime catalogs live in the owning
 * domain package (for example `@provon/connectors`).
 */
function checkClientApiRuntimeBoundaries(): void {
  const clientRoots = [
    path.join(root, 'cli/src'),
    path.join(root, 'packages/app'),
    path.join(root, 'desktop/src'),
  ];
  const clientExtensions = new Set(['.ts', '.tsx', '.svelte']);

  for (const clientRoot of clientRoots) {
    if (!existsSync(clientRoot)) continue;
    walk(clientRoot, (file) => {
      if (!clientExtensions.has(path.extname(file))) return;
      let code = readFileSync(file, 'utf8');
      if (file.endsWith('.svelte')) {
        code = [...code.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
          .map((match) => match[1])
          .join('\n');
      }
      const sourceFile = ts.createSourceFile(
        file,
        code,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS,
      );

      const report = (node: ts.Node, specifier: string): void => {
        const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        violations.push(
          `${relative(file)}:${line + 1} takes a runtime value from ${specifier}; import the shared catalog/DTO from its domain package instead`,
        );
      };

      const visit = (node: ts.Node): void => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
          const specifier = node.moduleSpecifier.text;
          if (!specifier.startsWith('@provon/api')) {
            ts.forEachChild(node, visit);
            return;
          }
          const clause = node.importClause;
          if (clause?.isTypeOnly) return;
          const named = clause?.namedBindings;
          if (!named) {
            if (clause?.name) report(node, specifier);
          } else if (ts.isNamedImports(named)) {
            const hasRuntimeBinding = named.elements.some((element) => !element.isTypeOnly);
            if (hasRuntimeBinding) report(node, specifier);
          } else if (ts.isNamespaceImport(named)) {
            report(node, specifier);
          }
        } else if (
          ts.isCallExpression(node) &&
          node.expression.kind === ts.SyntaxKind.ImportKeyword &&
          node.arguments[0] &&
          ts.isStringLiteral(node.arguments[0]) &&
          node.arguments[0].text.startsWith('@provon/api')
        ) {
          report(node, node.arguments[0].text);
        }
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
    });
  }
}

if (violations.length > 0) {
  console.error('Package boundary violations found:');
  for (const violation of violations) {
    console.error(`- ${violation}`);
  }
  process.exit(1);
}

function checkTranscriptModuleBoundaries(): void {
  const transcriptRoot = path.join(root, 'cli/src/transcripts');
  const pureModules = new Set([
    'claude-code.ts',
    'codebuddy.ts',
    'codex.ts',
    'copilot.ts',
    'cursor.ts',
    'droid.ts',
    'pi.ts',
    'qwen.ts',
    'antigravity.ts',
    'kimi.ts',
    'minimax.ts',
    'workbuddy.ts',
    'ids.ts',
    'parser.ts',
    'sanitization.ts',
    'tool-output.ts',
    'transcript-event.ts',
    'transcript.ts',
    'otel-projection.ts',
  ]);
  const importPattern = /(?:from\s+|import\s*(?:\(\s*)?|require\s*\(\s*)['"]([^'"]+)['"]/g;

  walk(transcriptRoot, (file) => {
    if (!pureModules.has(path.basename(file))) return;
    for (const match of readFileSync(file, 'utf8').matchAll(importPattern)) {
      const specifier = match[1]!;
      if (
        specifier === '@provon/telemetry-schema' ||
        specifier.startsWith('@provon/telemetry-schema/') ||
        specifier === '@provon/agent-catalog' ||
        specifier.startsWith('@provon/agent-catalog/')
      ) {
        continue;
      }
      const target = resolveRelativeSource(file, specifier);
      if (
        specifier.startsWith('./') &&
        target &&
        path.dirname(target) === transcriptRoot &&
        pureModules.has(path.basename(target))
      ) {
        continue;
      }
      violations.push(
        `${relative(file)} transcript parsing/projection must not import ${specifier}`,
      );
    }
  });
}

function checkNodeServerDirectoryBoundaries(): void {
  const sourceRoot = path.join(root, 'services/node-server/src');
  const graph = new Map<string, Set<string>>();

  walk(sourceRoot, (file) => {
    if (!sourceExtensions.has(path.extname(file)) || isTestSource(file)) return;
    const source = topLevelSourceEntry(sourceRoot, file);
    if (!source) return;

    for (const specifier of relativeImportSpecifiers(readFileSync(file, 'utf8'))) {
      const target = resolveRelativeSource(file, specifier);
      if (!target) continue;
      const destination = topLevelSourceEntry(sourceRoot, target);
      if (!destination || source === destination) continue;
      const dependencies = graph.get(source) ?? new Set<string>();
      dependencies.add(destination);
      graph.set(source, dependencies);

      if (nodeServerForbiddenDirectoryDependencies.get(source)?.has(destination)) {
        violations.push(
          `services/node-server/src/${source} must not depend on ${destination}: ${relative(file)} -> ${relative(target)}`,
        );
      }
    }
  });

  for (const cycle of findDirectedCycles(graph)) {
    violations.push(`services/node-server/src directory cycle: ${cycle.join(' -> ')}`);
  }
}

function relativeImportSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  const importPattern = /(?:from\s+|import\s*(?:\(\s*)?)['"](\.{1,2}\/[^'"]+)['"]/g;
  for (const match of source.matchAll(importPattern)) {
    if (match[1]) specifiers.push(match[1]);
  }
  return specifiers;
}

function resolveRelativeSource(importer: string, specifier: string): string | null {
  const unresolved = path.resolve(path.dirname(importer), specifier.replace(/\.js$/, ''));
  for (const candidate of [unresolved, `${unresolved}.ts`, `${unresolved}.tsx`]) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // Try the next TypeScript source candidate.
    }
  }
  return null;
}

function topLevelSourceEntry(sourceRoot: string, file: string): string | null {
  const [entry] = path.relative(sourceRoot, file).split(path.sep);
  return entry || null;
}

function findDirectedCycles(graph: ReadonlyMap<string, ReadonlySet<string>>): string[][] {
  const cycles = new Map<string, string[]>();
  const nodes = new Set<string>([
    ...graph.keys(),
    ...[...graph.values()].flatMap((dependencies) => [...dependencies]),
  ]);

  const visit = (
    start: string,
    current: string,
    pathEntries: string[],
    seen: Set<string>,
  ): void => {
    for (const dependency of graph.get(current) ?? []) {
      if (dependency === start) {
        const normalized = normalizeCycle(pathEntries);
        cycles.set(normalized.join('\u0000'), [...normalized, normalized[0]!]);
      } else if (!seen.has(dependency)) {
        visit(start, dependency, [...pathEntries, dependency], new Set([...seen, dependency]));
      }
    }
  };

  for (const node of nodes) visit(node, node, [node], new Set([node]));
  return [...cycles.values()].sort((left, right) => left.join().localeCompare(right.join()));
}

function normalizeCycle(cycle: readonly string[]): string[] {
  const rotations = cycle.map((_, index) => [...cycle.slice(index), ...cycle.slice(0, index)]);
  rotations.sort((left, right) => left.join('\u0000').localeCompare(right.join('\u0000')));
  return rotations[0] ?? [];
}

function checkPackageDependencies(zone: BoundaryZone, packageJsonPath: string): void {
  const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as Record<
    string,
    Record<string, unknown> | undefined
  >;
  for (const field of packageDependencyFields) {
    const deps = packageJson[field] ?? {};
    for (const forbidden of zone.forbidden) {
      if (Object.hasOwn(deps, forbidden)) {
        violations.push(`${zone.name} package.json ${field} must not depend on ${forbidden}`);
      }
    }
  }
}

function checkSourceImports(zone: BoundaryZone, file: string): void {
  if (!sourceExtensions.has(path.extname(file))) return;

  const text = readFileSync(file, 'utf8');
  const lines = text.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    for (const forbidden of zone.forbidden) {
      if (importsPackage(line, forbidden)) {
        violations.push(
          `${relative(file)}:${index + 1} must not import ${forbidden} in ${zone.name}`,
        );
      }
    }
  }
}

function importsPackage(line: string, packageName: string): boolean {
  const escaped = escapeRegex(packageName);
  const specifier = `${escaped}(?:/[^'"]*)?`;
  return new RegExp(
    `(?:from\\s+|import\\s*\\(\\s*|require\\s*\\(\\s*|^\\s*import\\s+)['"]${specifier}['"]`,
  ).test(line);
}

function walk(dir: string, visit: (file: string) => void): void {
  for (const entry of readdirSync(dir)) {
    if (ignoredDirectories.has(entry)) continue;
    const file = path.join(dir, entry);
    const stat = statSync(file);
    if (stat.isDirectory()) {
      walk(file, visit);
    } else {
      visit(file);
    }
  }
}

function relative(file: string): string {
  return path.relative(root, file);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
