/**
 * Offline Worker bundle size and boundary guard.
 *
 * Runs the repository-local esbuild compiler directly against every release-graph
 * Worker entry; no Wrangler invocation, no secrets, no remote resource action.
 * Pass `--root <repo>` to evaluate either workspace; the public repository is
 * the default because this script ships with it.
 *
 * Two checks per Worker:
 *  1. Uncompressed bytes against the Cloudflare Worker upload ceiling. The
 *     current official sources state 64 MiB (uncompressed) on both Free and Paid
 *     plans; the retired compressed checks (Free 3 MiB / Paid 10 MiB) were
 *     removed on 2026-09-04:
 *       - https://developers.cloudflare.com/workers/platform/limits/#worker-size
 *       - https://developers.cloudflare.com/changelog/post/2026-09-04-increased-worker-size-limit/
 *     The Limits page's 100 MB request-body row applies to HTTP request payloads,
 *     not the compiled Worker bundle, and is deliberately not compared here.
 *  2. gzip bytes against the internal engineering budget declared in
 *     scripts/release/graph.json (validation.gzipKiB), plus forbidden input
 *     patterns. Internal gzip budgets are hygiene guards; gzip is reference-only
 *     on the platform, never a platform limit.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { BuildOptions, Metafile } from 'esbuild';
import { parse } from 'smol-toml';
import { repositoryRoot } from '../tooling/repository.js';

type EsbuildModule = typeof import('esbuild');

interface WorkerValidation {
  gzipKiB?: number;
  forbiddenInputs?: readonly string[];
  forbiddenInputPatterns?: readonly string[];
}

interface WorkerComponent {
  id: string;
  kind: string;
  configTemplate?: string;
  validation?: WorkerValidation;
}

interface ReleaseGraph {
  components: WorkerComponent[];
}

interface WorkerTomlConfig {
  main?: string;
}

// Verified official Worker upload ceiling: uncompressed 64 MiB, both plans.
const PLATFORM_RAW_LIMIT_BYTES = 64 * 1024 * 1024;

export function parseRoot(argv: readonly string[], defaultRoot: string = repositoryRoot): string {
  let root = defaultRoot;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--root') {
      const value = argv[index + 1];
      if (!value) throw new Error('--root requires a repository directory');
      // Repeat occurrences resolve to the last one: the final --root wins,
      // preserving the original positional override semantics.
      root = path.resolve(value);
    }
  }
  return root;
}

export function normalizeSource(source: string, root: string): string {
  let normalized = source.replace(/\\/g, '/');
  if (root && normalized.startsWith(`${root}/`)) normalized = normalized.slice(root.length + 1);
  return normalized.replace(/^webpack:\/\//, '').replace(/^(\.\.\/)+/, '');
}

export function globToRegExp(pattern: string): RegExp {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^/]*');
  return new RegExp(`^${source}$`);
}

export function findForbiddenInputs(
  validation: WorkerValidation | undefined,
  metafile: Metafile | undefined,
  root: string,
): string[] {
  const exact = validation?.forbiddenInputs ?? [];
  const patterns = (validation?.forbiddenInputPatterns ?? []).map(globToRegExp);
  return Object.keys(metafile?.inputs ?? {})
    .map((input) => normalizeSource(input, root))
    .filter(
      (input) =>
        exact.some((forbidden) => input.endsWith(forbidden)) ||
        patterns.some((pattern) => pattern.test(input)),
    )
    .sort();
}

/** Positive internal budget only: undefined, NaN, zero and negative values fail. */
export function hasPositiveBudget(validation: WorkerValidation | undefined): boolean {
  return (
    validation !== undefined && Number.isFinite(validation.gzipKiB) && (validation.gzipKiB ?? 0) > 0
  );
}

/** Budget ceiling in bytes; null when no positive budget applies. */
export function budgetByteLimit(validation: WorkerValidation | undefined): number | null {
  if (
    validation === undefined ||
    !hasPositiveBudget(validation) ||
    validation.gzipKiB === undefined
  ) {
    return null;
  }
  return validation.gzipKiB * 1024;
}

export interface WorkerCheckStatusInput {
  hasBudget: boolean;
  overBudget: boolean;
  overPlatform: boolean;
  forbiddenCount: number;
}

export function workerCheckStatus(input: WorkerCheckStatusInput): 'ok' | 'FAIL' {
  const failed =
    !input.hasBudget || input.overBudget || input.overPlatform || input.forbiddenCount > 0;
  return failed ? 'FAIL' : 'ok';
}

async function main(): Promise<void> {
  const root = parseRoot(process.argv.slice(2));
  const graphPath = path.join(root, 'scripts/release/graph.json');
  if (!fs.existsSync(graphPath)) {
    console.error(`Offline bundle guard: release graph not found under ${root}`);
    process.exit(1);
  }
  const graph = JSON.parse(fs.readFileSync(graphPath, 'utf8')) as ReleaseGraph;
  const workers = graph.components.filter((component) => component.kind === 'worker');
  if (workers.length === 0) {
    console.error('Offline bundle guard: no kind=worker components declared in the release graph');
    process.exit(1);
  }

  const rootRequire = createRequire(path.join(root, 'package.json'));
  const esbuild = (await import(rootRequire.resolve('esbuild'))) as EsbuildModule;

  const failures: string[] = [];
  console.log(`root: ${root}`);
  console.log('target              rawKiB  gzipKiB  budgetKiB  status');
  console.log('-'.repeat(72));

  for (const component of workers) {
    const validation = component.validation;
    const hasBudget = hasPositiveBudget(validation);
    if (!hasBudget) {
      failures.push(`${component.id}: Worker missing a positive validation.gzipKiB budget`);
    }
    if (!component.configTemplate) {
      failures.push(`${component.id}: Worker missing configTemplate in release graph`);
      console.log(`${component.id.padEnd(19)} missing config`);
      continue;
    }

    const configPath = path.join(root, component.configTemplate);
    const config = parse(fs.readFileSync(configPath, 'utf8')) as WorkerTomlConfig;
    if (!config.main) {
      failures.push(
        `${component.id}: example config ${component.configTemplate} has no main entry`,
      );
      console.log(`${component.id.padEnd(19)} missing main`);
      continue;
    }
    const entryPath = path.join(path.dirname(configPath), config.main);
    const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-bundle-'));
    const outfile = path.join(stageDir, 'entry.js');

    try {
      const options: BuildOptions = {
        absWorkingDir: root,
        entryPoints: [entryPath],
        bundle: true,
        format: 'esm',
        platform: 'neutral',
        // nodejs_compat provides Node builtins at runtime; keep them out of the
        // offline measurement bundle instead of inlining a Node polyfill.
        external: [
          'cloudflare:*',
          'node:*',
          'crypto',
          'buffer',
          'util',
          'events',
          'stream',
          'assert',
          'path',
          'url',
          'os',
          'fs',
          'http',
          'https',
          'tls',
          'net',
          'dns',
          'child_process',
          'process',
          'string_decoder',
          'querystring',
        ],
        minify: true,
        metafile: true,
        tsconfig: 'tsconfig.base.json',
        outfile,
        logLevel: 'silent',
      };
      const result = await esbuild.build(options);

      const buildErrors = result.errors.map((error) => error.text).filter(Boolean);
      if (buildErrors.length > 0) {
        failures.push(`${component.id}: esbuild errors:\n  ${buildErrors.join('\n  ')}`);
        console.log(`${component.id.padEnd(19)} build error`);
        continue;
      }
      if (!fs.existsSync(outfile)) {
        failures.push(`${component.id}: esbuild produced no output`);
        console.log(`${component.id.padEnd(19)} no output`);
        continue;
      }

      const raw = fs.readFileSync(outfile);
      const gzip = zlib.gzipSync(raw, { level: 9 });
      const budgetBytes = budgetByteLimit(validation);
      const overBudget = budgetBytes !== null && gzip.length > budgetBytes;
      const overPlatform = raw.length > PLATFORM_RAW_LIMIT_BYTES;
      const forbidden = findForbiddenInputs(validation, result.metafile, root);

      const status = workerCheckStatus({
        hasBudget,
        overBudget,
        overPlatform,
        forbiddenCount: forbidden.length,
      });
      const budgetLabel = hasBudget ? String(validation?.gzipKiB) : 'none';
      console.log(
        `${component.id.padEnd(19)} ` +
          `${(raw.length / 1024).toFixed(2).padStart(7)} ` +
          `${(gzip.length / 1024).toFixed(2).padStart(8)} ` +
          `${budgetLabel.padStart(10)}  ${status}`,
      );

      if (overPlatform) {
        failures.push(`${component.id}: raw bundle exceeds 64 MiB uncompressed Worker ceiling`);
      }
      if (overBudget) {
        failures.push(
          `${component.id}: gzip ${(gzip.length / 1024).toFixed(2)} KiB > internal budget ${
            validation!.gzipKiB
          } KiB`,
        );
      }
      if (forbidden.length > 0) {
        failures.push(`${component.id}: forbidden bundle inputs:\n  ${forbidden.join('\n  ')}`);
      }
    } catch (error) {
      failures.push(
        `${component.id}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
      );
      console.log(`${component.id.padEnd(19)} build exception`);
    } finally {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
  }

  if (failures.length > 0) {
    console.error('\nOffline bundle guard failures:');
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
  }
  console.log(
    '\nAll release-graph Workers fit internal gzip budgets, the uncompressed platform ceiling, and input boundaries.',
  );
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] === currentFile) {
  main().catch((error) => {
    console.error(error instanceof Error ? error : String(error));
    process.exitCode = 1;
  });
}
