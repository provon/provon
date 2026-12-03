import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { workerConfigTargets } from './validation-targets.js';

const legacyWorkerVars = ['PROVON_TELEMETRY_DB_URL'];
const legacyWorkerSections = ['hyperdrive'];
const alignedArraySections = new Map<string, string>([
  ['containers', 'name'],
  ['d1_databases', 'binding'],
  ['durable_objects.bindings', 'name'],
  ['kv_namespaces', 'binding'],
  ['queues.consumers', 'queue'],
  ['queues.producers', 'binding'],
  ['r2_buckets', 'binding'],
  ['services', 'binding'],
]);

export function localWorkerConfigIssues(repoRoot: string): string[] {
  const issues: string[] = [];
  const expectedConfigs = new Set(
    workerConfigTargets.flatMap((target) => [
      resolve(repoRoot, target.exampleConfig),
      resolve(repoRoot, target.localConfig),
    ]),
  );
  const workerConfigDir = resolve(repoRoot, 'services/cloudflare');
  for (const entry of readdirSync(workerConfigDir)) {
    if (!/^wrangler\..+\.toml$/.test(entry)) continue;
    const configPath = resolve(workerConfigDir, entry);
    if (expectedConfigs.has(configPath)) continue;
    issues.push(`Unmanaged Cloudflare Wrangler config is not part of the release set: ${entry}`);
  }

  for (const target of workerConfigTargets) {
    const localPath = resolve(repoRoot, target.localConfig);
    const examplePath = resolve(repoRoot, target.exampleConfig);

    if (!existsSync(localPath)) {
      issues.push(`Missing local config: ${target.localConfig}`);
      continue;
    }

    const localConfig = readFileSync(localPath, 'utf8');
    const exampleConfig = readFileSync(examplePath, 'utf8');
    const localVars = parseVars(localConfig);
    const exampleVars = parseVars(exampleConfig);
    const localSections = parseSections(localConfig);
    const exampleSections = parseSections(exampleConfig);
    const localArrayBindings = parseAlignedArrayBindings(localConfig);
    const exampleArrayBindings = parseAlignedArrayBindings(exampleConfig);
    const placeholderVars = parsePlaceholderAssignments(localConfig);

    const missingVars = difference(exampleVars, localVars);
    if (missingVars.length > 0) {
      issues.push(
        `${target.localConfig} is missing [vars] from ${target.exampleConfig}: ` +
          missingVars.join(', '),
      );
    }

    const staleVars = legacyWorkerVars.filter((name) => localVars.has(name));
    if (staleVars.length > 0) {
      issues.push(`${target.localConfig} contains legacy telemetry vars: ${staleVars.join(', ')}`);
    }

    const staleSections = legacyWorkerSections.filter(
      (name) => localSections.has(name) && !exampleSections.has(name),
    );
    if (staleSections.length > 0) {
      issues.push(
        `${target.localConfig} contains sections no longer present in the example: ` +
          staleSections.map((name) => `[${name}]`).join(', '),
      );
    }

    const missingArrayBindings = difference(exampleArrayBindings, localArrayBindings);
    if (missingArrayBindings.length > 0) {
      issues.push(
        `${target.localConfig} is missing Cloudflare bindings from ${target.exampleConfig}: ` +
          missingArrayBindings.join(', '),
      );
    }

    const staleArrayBindings = difference(localArrayBindings, exampleArrayBindings);
    if (staleArrayBindings.length > 0) {
      issues.push(
        `${target.localConfig} contains Cloudflare bindings no longer present in ` +
          `${target.exampleConfig}: ${staleArrayBindings.join(', ')}`,
      );
    }

    if (placeholderVars.length > 0) {
      issues.push(
        `${target.localConfig} still contains placeholder values: ${placeholderVars.join(', ')}`,
      );
    }
  }

  return issues;
}

function parseVars(config: string): Set<string> {
  const vars = new Set<string>();
  let inVars = false;

  for (const rawLine of config.split(/\r?\n/)) {
    const line = stripInlineComment(rawLine).trim();
    if (!line) continue;

    const section = /^\[\[?([^\]]+)\]\]?$/.exec(line);
    if (section) {
      inVars = section[1]!.trim() === 'vars';
      continue;
    }

    if (!inVars) continue;
    const assignment = /^([A-Z0-9_]+)\s*=/.exec(line);
    if (assignment) vars.add(assignment[1]!);
  }

  return vars;
}

function parseSections(config: string): Set<string> {
  const sections = new Set<string>();

  for (const rawLine of config.split(/\r?\n/)) {
    const line = stripInlineComment(rawLine).trim();
    const section = /^\[\[?([^\]]+)\]\]?$/.exec(line);
    if (section) sections.add(section[1]!.trim());
  }

  return sections;
}

function parseAlignedArrayBindings(config: string): Set<string> {
  const bindings = new Set<string>();
  let currentArraySection: string | undefined;
  let currentEntries: Array<[string, string]> = [];

  for (const rawLine of config.split(/\r?\n/)) {
    const line = stripInlineComment(rawLine).trim();
    if (!line) continue;

    const arraySection = /^\[\[([^\]]+)\]\]$/.exec(line);
    if (arraySection) {
      flushCurrentAlignedArrayBinding(bindings, currentArraySection, currentEntries);
      currentArraySection = arraySection[1]!.trim();
      currentEntries = [];
      continue;
    }

    const tableSection = /^\[([^\]]+)\]$/.exec(line);
    if (tableSection) {
      flushCurrentAlignedArrayBinding(bindings, currentArraySection, currentEntries);
      currentArraySection = undefined;
      currentEntries = [];
      continue;
    }

    if (!currentArraySection || !alignedArraySections.has(currentArraySection)) continue;
    const assignment = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
    if (assignment) {
      currentEntries.push([assignment[1]!, unquote(assignment[2]!.trim())]);
    }
  }

  flushCurrentAlignedArrayBinding(bindings, currentArraySection, currentEntries);
  return bindings;
}

function flushCurrentAlignedArrayBinding(
  bindings: Set<string>,
  section: string | undefined,
  entries: ReadonlyArray<readonly [string, string]>,
): void {
  if (!section) return;
  const identityKey = alignedArraySections.get(section);
  if (!identityKey) return;
  const entry = entries.find(([key]) => key === identityKey);
  if (!entry) return;
  bindings.add(`${section}.${identityKey}:${entry[1]}`);
}

function parsePlaceholderAssignments(config: string): string[] {
  const vars: string[] = [];

  for (const rawLine of config.split(/\r?\n/)) {
    const line = stripInlineComment(rawLine).trim();
    if (!line) continue;
    const assignment = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
    if (!assignment) continue;
    if (isPlaceholder(unquote(assignment[2]!.trim()))) vars.push(assignment[1]!);
  }

  return vars.sort();
}

function stripInlineComment(line: string): string {
  const commentAt = line.indexOf('#');
  return commentAt === -1 ? line : line.slice(0, commentAt);
}

function unquote(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function isPlaceholder(value: string): boolean {
  return /^replace-with/i.test(value) || value === 'your-token';
}

function difference(required: ReadonlySet<string>, actual: ReadonlySet<string>): string[] {
  return Array.from(required)
    .filter((value) => !actual.has(value))
    .sort();
}
