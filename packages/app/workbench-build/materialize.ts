import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveWorkbenchHostName, workbenchHost } from '../src/workbench/hosts.ts';
import type { WorkbenchHostName } from '../src/workbench/hosts.ts';

const routeModuleNames = [
  'layout.svelte',
  'layout.ts',
  'layout.server.ts',
  'page.svelte',
  'page.ts',
  'page.server.ts',
  'error.svelte',
  'server.ts',
] as const;

type WorkbenchRouteModuleFile = (typeof routeModuleNames)[number];

/** Neutral host descriptor: capabilities flags, module list, and optional slots. */
export interface WorkbenchHostDescriptor {
  capabilities: Record<string, boolean>;
  productModules: readonly string[];
  slots?: { gatewayProvider?: string };
}

interface WorkbenchMaterializeOptions {
  appSourceRoot?: string;
  generatedRoutesRoot?: string;
  generatedTsconfigRoot?: string;
  generatedWorkbenchRoot?: string;
  svelteKitOutDir?: string;
  workbenchRoot?: string;
  /** Extra host registry; unknown keys fall back to the public `workbenchHosts` manifest. */
  registry?: Record<string, WorkbenchHostDescriptor>;
  /** Per-module source root; defaults to `<workbenchRoot>/product-modules/<module>`. */
  moduleRoots?: Record<string, string>;
  /** Development fixtures are never projected unless the caller explicitly opts in. */
  includeDevelopmentRoutes?: boolean;
}

interface MaterializedWorkbenchRoutes {
  routes: string;
  host: string;
  tsconfig: string;
}

interface WorkbenchRouteSourceFile {
  sourceModule: string;
  routeFile: WorkbenchRouteModuleFile;
  routePath: string;
  sourcePath: string;
}

const workbenchBuildRoot = dirname(fileURLToPath(import.meta.url));
const appRoot = workbenchBuildRoot.endsWith(`${sep}dist${sep}workbench-build`)
  ? resolve(workbenchBuildRoot, '..', '..')
  : resolve(workbenchBuildRoot, '..');
const defaultWorkbenchRoot = join(appRoot, 'src/workbench');
const defaultGeneratedRoutesRoot = join(appRoot, '.generated/routes');
const defaultGeneratedTsconfigRoot = join(appRoot, '.generated/tsconfig');
const defaultGeneratedWorkbenchRoot = join(appRoot, '.generated/workbench');
const routeModuleNameSet = new Set<string>(routeModuleNames);

export function workbenchHostModulePath(
  hostName: string,
  options: WorkbenchMaterializeOptions = {},
) {
  resolveDescriptor(hostName, options);
  return join(generatedWorkbenchRoot(options), hostName, 'host.ts');
}

export function materializeWorkbenchRoutes(
  hostName: string,
  options: WorkbenchMaterializeOptions = {},
): MaterializedWorkbenchRoutes {
  const resolvedHostName = resolveWorkbenchHostName(hostName);
  const descriptor = resolveDescriptor(resolvedHostName, options);
  const { capabilities, productModules } = descriptor;
  const workbenchRoot = options.workbenchRoot ?? defaultWorkbenchRoot;
  const targetRoutes = generatedRoutesPath(resolvedHostName, options);
  const targetHostModule = workbenchHostModulePath(resolvedHostName, options);
  const targetTsconfig = generatedTsconfigPath(resolvedHostName, options);
  const projectedRoutes = new Map<string, string>();

  mkdirSync(targetRoutes, { recursive: true });
  writeGeneratedFile(targetHostModule, hostModuleProjection(capabilities));
  writeGeneratedFile(
    targetTsconfig,
    typecheckConfigProjection(resolvedHostName, targetTsconfig, targetRoutes, options),
  );
  validateHostProductModules(productModules, workbenchRoot, options.moduleRoots);

  for (const route of discoverWorkbenchRouteFiles(
    productModules,
    workbenchRoot,
    options.moduleRoots,
    options.includeDevelopmentRoutes ?? false,
  )) {
    projectWorkbenchRoute(route, targetRoutes, projectedRoutes);
  }
  pruneStaleGeneratedRouteFiles(targetRoutes, projectedRoutes);

  return { routes: targetRoutes, host: targetHostModule, tsconfig: targetTsconfig };
}

function resolveDescriptor(
  hostName: string,
  options: WorkbenchMaterializeOptions,
): WorkbenchHostDescriptor {
  const registry = options.registry;
  if (registry && Object.hasOwn(registry, hostName)) {
    return registry[hostName];
  }
  return workbenchHost(resolveWorkbenchHostName(hostName));
}

function moduleSourceRoot(
  productModule: string,
  workbenchRoot: string,
  moduleRoots?: Record<string, string>,
) {
  return moduleRoots?.[productModule] ?? join(workbenchRoot, 'product-modules', productModule);
}

function validateHostProductModules(
  productModules: readonly string[],
  workbenchRoot: string,
  moduleRoots?: Record<string, string>,
) {
  for (const productModule of productModules) {
    const productModuleRoot = moduleSourceRoot(productModule, workbenchRoot, moduleRoots);
    if (!existsSync(productModuleRoot)) {
      throw new Error(`Workbench product module is missing: ${productModule}`);
    }
  }
}

function discoverWorkbenchRouteFiles(
  productModules: readonly string[],
  workbenchRoot: string,
  moduleRoots: Record<string, string> | undefined,
  includeDevelopmentRoutes: boolean,
): WorkbenchRouteSourceFile[] {
  const routes: WorkbenchRouteSourceFile[] = [];

  for (const productModule of productModules) {
    const sourceRoot = join(moduleSourceRoot(productModule, workbenchRoot, moduleRoots), 'routes');
    if (!existsSync(sourceRoot)) continue;

    for (const sourcePath of listFiles(sourceRoot)) {
      const routeFile = routeModuleFile(sourcePath);
      if (!routeFile) continue;
      const routePath = normalizePath(relative(sourceRoot, dirname(sourcePath)));
      if (!includeDevelopmentRoutes && routePath.split('/').includes('(dev)')) continue;
      routes.push({
        sourceModule: productModule,
        routeFile,
        routePath,
        sourcePath,
      });
    }
  }

  return routes.sort(
    (left, right) =>
      routeProjectedPath(left).localeCompare(routeProjectedPath(right)) ||
      left.sourceModule.localeCompare(right.sourceModule),
  );
}

function projectWorkbenchRoute(
  route: WorkbenchRouteSourceFile,
  targetRoutes: string,
  projectedRoutes: Map<string, string>,
) {
  const routePath = routeProjectedPath(route);
  const owner = projectedRoutes.get(routePath);
  if (owner) {
    throw new Error(
      `Workbench route product module collision at ${routePath}: ${owner} and ${route.sourceModule}.`,
    );
  }

  const targetFile = join(targetRoutes, routePath);
  writeGeneratedFile(targetFile, routeProjection(targetFile, route.sourcePath));
  projectedRoutes.set(routePath, route.sourceModule);
}

function routeModuleFile(sourceFile: string): WorkbenchRouteModuleFile | null {
  const routeFile = basename(sourceFile);
  return routeModuleNameSet.has(routeFile) ? (routeFile as WorkbenchRouteModuleFile) : null;
}

function routeProjectedPath(route: WorkbenchRouteSourceFile) {
  return normalizePath(join(route.routePath, `+${route.routeFile}`));
}

function routeProjection(targetFile: string, sourceFile: string) {
  if (sourceFile.endsWith('.svelte')) {
    const rawSource = readFileSync(sourceFile, 'utf8');
    if (!/<script\b/i.test(rawSource)) {
      return rawSource;
    }

    const source = moduleImport(dirname(targetFile), sourceFile);

    if (basename(sourceFile) === 'layout.svelte') {
      return `<script lang="ts">
  import type { ComponentProps } from 'svelte';
  import RouteComponent from '${source}';

  let { children, ...props }: ComponentProps<typeof RouteComponent> = $props();
</script>

<RouteComponent {...props}>
  {@render children?.()}
</RouteComponent>
`;
    }

    if (
      basename(sourceFile) === 'page.svelte' &&
      /export\s+const\s+snapshot\b/.test(readFileSync(sourceFile, 'utf8'))
    ) {
      return `<script lang="ts">
  import type { Snapshot } from '@sveltejs/kit';
  import RouteComponent from '${source}';
  let props = $props();
  let route = $state<RouteComponent | null>(null);
  export const snapshot: Snapshot = {
    capture: () => route?.snapshot.capture() ?? null,
    restore: (state) => route?.snapshot.restore(state),
  };
</script>

<RouteComponent bind:this={route} {...props} />
`;
    }

    return `<script lang="ts">
  import RouteComponent from '${source}';

  let props = $props();
</script>

<RouteComponent {...props} />
`;
  }

  return `export * from '${moduleImport(dirname(targetFile), sourceFile)}';
`;
}

function hostModuleProjection(capabilities: Record<string, boolean>) {
  return `export const workbenchHostCapabilities = ${JSON.stringify(
    capabilities,
    null,
    2,
  )} as const;
`;
}

function typecheckConfigProjection(
  hostName: WorkbenchHostName,
  targetFile: string,
  targetRoutes: string,
  options: WorkbenchMaterializeOptions,
) {
  const configDirectory = dirname(targetFile);
  const appSourceRoot = options.appSourceRoot ?? join(appRoot, 'src');
  const svelteKitOutDir = options.svelteKitOutDir ?? join(appRoot, '.svelte-kit', hostName);
  const fromConfig = (targetPath: string) => relativeConfigPath(configDirectory, targetPath);

  return `${JSON.stringify(
    {
      extends: fromConfig(join(svelteKitOutDir, 'tsconfig.json')),
      compilerOptions: {
        allowJs: true,
        checkJs: true,
        esModuleInterop: true,
        forceConsistentCasingInFileNames: true,
        resolveJsonModule: true,
        skipLibCheck: true,
        sourceMap: true,
        strict: true,
        moduleResolution: 'bundler',
        allowImportingTsExtensions: true,
      },
      include: [
        fromConfig(join(svelteKitOutDir, 'ambient.d.ts')),
        fromConfig(join(svelteKitOutDir, 'non-ambient.d.ts')),
        fromConfig(join(svelteKitOutDir, 'types/**/$types.d.ts')),
        fromConfig(join(appSourceRoot, 'app.d.ts')),
        fromConfig(join(appSourceRoot, 'workbench/**/*.ts')),
        fromConfig(join(appSourceRoot, 'workbench/**/*.svelte')),
        `${fromConfig(targetRoutes)}/**/*.js`,
        `${fromConfig(targetRoutes)}/**/*.ts`,
        `${fromConfig(targetRoutes)}/**/*.svelte`,
      ],
      exclude: [
        fromConfig(join(appRoot, 'node_modules/**')),
        `${fromConfig(appSourceRoot)}/**/*.test.ts`,
        `${fromConfig(appSourceRoot)}/**/*.style.test.ts`,
        `${fromConfig(appSourceRoot)}/**/*.load.test.ts`,
      ],
    },
    null,
    2,
  )}\n`;
}

function writeGeneratedFile(targetFile: string, content: string) {
  const targetDirectory = dirname(targetFile);
  mkdirSync(targetDirectory, { recursive: true });
  if (existsSync(targetFile) && readFileSync(targetFile, 'utf-8') === content) {
    return;
  }
  const tempFile = join(
    targetDirectory,
    `.tmp-${basename(targetFile)}-${process.pid}-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`,
  );

  try {
    writeFileSync(tempFile, content);
    renameSync(tempFile, targetFile);
  } catch (error) {
    rmSync(tempFile, { force: true });
    throw error;
  }
}

function pruneStaleGeneratedRouteFiles(
  targetRoutes: string,
  projectedRoutes: ReadonlyMap<string, string>,
) {
  for (const generatedFile of listFiles(targetRoutes)) {
    const routePath = normalizePath(relative(targetRoutes, generatedFile));
    if (!projectedRoutes.has(routePath)) {
      rmSync(generatedFile, { force: true });
    }
  }

  pruneEmptyDirectories(targetRoutes);
}

function pruneEmptyDirectories(directory: string, root: string = directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) pruneEmptyDirectories(path, root);
  }

  if (directory !== root && readdirSync(directory).length === 0) {
    rmdirSync(directory);
  }
}

function listFiles(root: string) {
  const files: string[] = [];
  const stack = [root];

  while (stack.length > 0) {
    const directory = stack.pop();
    if (!directory) continue;

    const entries = readdirSync(directory, { withFileTypes: true }).sort((left, right) =>
      left.name.localeCompare(right.name),
    );

    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        stack.push(path);
      } else if (entry.isFile()) {
        files.push(path);
      }
    }
  }

  return files.sort((left, right) => normalizePath(left).localeCompare(normalizePath(right)));
}

function moduleImport(fromDirectory: string, targetFile: string) {
  const path = normalizePath(relative(fromDirectory, targetFile));
  return path.startsWith('.') ? path : `./${path}`;
}

function generatedWorkbenchRoot(options: WorkbenchMaterializeOptions) {
  if (options.generatedWorkbenchRoot) return options.generatedWorkbenchRoot;
  if (options.generatedRoutesRoot) return join(dirname(options.generatedRoutesRoot), 'workbench');
  return defaultGeneratedWorkbenchRoot;
}

function generatedRoutesPath(hostName: WorkbenchHostName, options: WorkbenchMaterializeOptions) {
  return join(options.generatedRoutesRoot ?? defaultGeneratedRoutesRoot, hostName);
}

function generatedTsconfigPath(hostName: WorkbenchHostName, options: WorkbenchMaterializeOptions) {
  return join(generatedTsconfigRoot(options), `${hostName}.json`);
}

function generatedTsconfigRoot(options: WorkbenchMaterializeOptions) {
  if (options.generatedTsconfigRoot) return options.generatedTsconfigRoot;
  if (options.generatedRoutesRoot) return join(dirname(options.generatedRoutesRoot), 'tsconfig');
  return defaultGeneratedTsconfigRoot;
}

function relativeConfigPath(fromDirectory: string, targetPath: string) {
  const path = normalizePath(relative(fromDirectory, targetPath));
  return path.startsWith('.') ? path : `./${path}`;
}

function normalizePath(path: string) {
  return path.split('\\').join('/');
}
