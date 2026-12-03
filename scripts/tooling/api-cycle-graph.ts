import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { listFiles } from './files.js';

/**
 * Dependency graph used by `check:api-cycles`.
 *
 * Edges are classified before cycle detection:
 *  - `runtime` edges (value imports, re-exports and dynamic `import()`) execute at
 *    module load and produce real runtime initialization cycles, which fail the check.
 *  - `type` edges (`import type`, `export type`) are erased by the TypeScript emit and
 *    never load a module at runtime; they are reported separately as non-blocking notes so
 *    type-level back-edges remain visible without being mistaken for runtime cycles.
 */

export type EdgeKind = 'runtime' | 'type';

export interface ClassifiedSpecifiers {
  runtime: string[];
  typeOnly: string[];
}

const TYPE_IMPORT_STATEMENT = /^\s*import\s+type\b[^;]*?from\s*'([^']+)'/gm;
const TYPE_EXPORT_STATEMENT = /^\s*export\s+type\b[^;]*?from\s*'([^']+)'/gm;
const RUNTIME_IMPORT_STATEMENT = /^\s*(?:import|export)(?!\s+type\b)[^;]*?from\s*'([^']+)'/gm;
const DYNAMIC_IMPORT = /\bimport\(\s*'([^']+)'\s*\)/gm;

export function classifySpecifiers(source: string): ClassifiedSpecifiers {
  const typeOnly = new Set<string>();
  const runtime = new Set<string>();
  for (const match of source.matchAll(TYPE_IMPORT_STATEMENT)) typeOnly.add(match[1]!);
  for (const match of source.matchAll(TYPE_EXPORT_STATEMENT)) typeOnly.add(match[1]!);
  for (const match of source.matchAll(DYNAMIC_IMPORT)) runtime.add(match[1]!);
  // The runtime regex already excludes leading `import type` / `export type` statements;
  // a specifier reached through a value statement elsewhere in the file stays runtime even
  // when another statement imports the same module purely for types.
  for (const match of source.matchAll(RUNTIME_IMPORT_STATEMENT)) runtime.add(match[1]!);
  return { runtime: [...runtime], typeOnly: [...typeOnly] };
}

function resolveRelativeImport(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  let candidate = path.resolve(path.dirname(fromFile), specifier);
  if (candidate.endsWith('.js')) candidate = candidate.slice(0, -3) + '.ts';
  if (!candidate.endsWith('.ts')) candidate += '.ts';
  return existsSync(candidate) ? candidate : null;
}

function moduleOf(filePath: string, srcRoot: string): string {
  const relative = path.relative(srcRoot, filePath);
  const segments = relative.split(path.sep);
  return segments[0] ?? '(root)';
}

interface Adjacency {
  edges: Map<string, Set<string>>;
}

function detectCycles(adjacency: Adjacency['edges']): string[][] {
  const cycles: string[][] = [];
  const visited = new Set<string>();
  const currentStack: string[] = [];
  const onStack = new Set<string>();

  const dfs = (node: string): void => {
    visited.add(node);
    currentStack.push(node);
    onStack.add(node);
    for (const neighbor of adjacency.get(node) ?? []) {
      if (!visited.has(neighbor)) {
        dfs(neighbor);
      } else if (onStack.has(neighbor)) {
        const cycleStart = currentStack.indexOf(neighbor);
        cycles.push([...currentStack.slice(cycleStart), neighbor]);
      }
    }
    onStack.delete(node);
    currentStack.pop();
  };

  for (const node of adjacency.keys()) {
    if (!visited.has(node)) dfs(node);
  }
  return cycles;
}

function dedupeCycles(cycles: string[][]): string[] {
  const seen = new Set<string>();
  const output: string[] = [];
  for (const cycle of cycles) {
    const key = cycle.join(' -> ');
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(key);
  }
  return output;
}

function moduleAdjacency(fileAdjacency: Adjacency['edges'], srcRoot: string): Adjacency['edges'] {
  const adjacency = new Map<string, Set<string>>();
  for (const [fromFile, targets] of fileAdjacency) {
    const fromModule = moduleOf(fromFile, srcRoot);
    for (const toFile of targets) {
      const toModule = moduleOf(toFile, srcRoot);
      if (fromModule === toModule) continue;
      if (!adjacency.has(fromModule)) adjacency.set(fromModule, new Set());
      adjacency.get(fromModule)!.add(toModule);
    }
  }
  return adjacency;
}

export interface ApiCycleReport {
  scannedFileCount: number;
  moduleCount: number;
  runtimeFileCycles: string[];
  runtimeModuleCycles: string[];
  typeOnlyFileCycles: string[];
  typeOnlyModuleCycles: string[];
}

export function analyzeApiCycleGraph(srcRoot: string): ApiCycleReport {
  const runtimeFiles = new Map<string, Set<string>>();
  const typeFiles = new Map<string, Set<string>>();
  const files = listFiles(srcRoot, {
    extensions: ['.ts'],
    excludeFile: (filePath) => filePath.endsWith('.test.ts'),
  });

  for (const filePath of files) {
    const source = readFileSyncSafe(filePath);
    if (source === null) continue;
    const { runtime, typeOnly } = classifySpecifiers(source);
    for (const specifier of runtime) {
      const target = resolveRelativeImport(filePath, specifier);
      if (!target) continue;
      if (!runtimeFiles.has(filePath)) runtimeFiles.set(filePath, new Set());
      runtimeFiles.get(filePath)!.add(target);
    }
    for (const specifier of typeOnly) {
      const target = resolveRelativeImport(filePath, specifier);
      if (!target) continue;
      if (!typeFiles.has(filePath)) typeFiles.set(filePath, new Set());
      typeFiles.get(filePath)!.add(target);
    }
  }

  const runtimeFileCycles = dedupeCycles(detectCycles(runtimeFiles));
  const runtimeModuleCycles = dedupeCycles(detectCycles(moduleAdjacency(runtimeFiles, srcRoot)));

  // Type-only cycles must be reported only when they are not already covered by a
  // runtime cycle on the same files/modules.
  const runtimeFileSet = new Set(runtimeFileCycles);
  const typeOnlyFileCycles = dedupeCycles(detectCycles(typeFiles)).filter(
    (cycle) => !runtimeFileSet.has(cycle),
  );
  const runtimeModuleSet = new Set(runtimeModuleCycles);
  const typeOnlyModuleCycles = dedupeCycles(
    detectCycles(moduleAdjacency(typeFiles, srcRoot)),
  ).filter((cycle) => !runtimeModuleSet.has(cycle));

  const moduleCount = new Set<string>();
  for (const file of files) moduleCount.add(moduleOf(file, srcRoot));

  return {
    scannedFileCount: files.length,
    moduleCount: moduleCount.size,
    runtimeFileCycles,
    runtimeModuleCycles,
    typeOnlyFileCycles,
    typeOnlyModuleCycles,
  };
}

function readFileSyncSafe(filePath: string): string | null {
  try {
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}
