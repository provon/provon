import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parse, stringify, type TomlTable } from 'smol-toml';

interface MaterializeWorkerConfigsOptions {
  repoRoot: string;
  configs: readonly string[];
  vars?: ReadonlyMap<string, string>;
  tag?: string;
  transform?: (config: TomlTable, sourcePath: string) => void;
}

export function materializeWorkerConfigs({
  repoRoot,
  configs,
  vars = new Map(),
  tag = String(process.pid),
  transform,
}: MaterializeWorkerConfigsOptions): { paths: string[]; cleanup: () => void } {
  const paths: string[] = [];
  let cleaned = false;

  try {
    for (const config of configs) {
      const sourcePath = resolve(repoRoot, config);
      const parsed = parse(readFileSync(sourcePath, 'utf8'));
      parsed.vars = {
        ...objectTable(parsed.vars),
        ...Object.fromEntries(
          [...vars.entries()].sort(([left], [right]) => left.localeCompare(right)),
        ),
      };
      transform?.(parsed, config);

      const generatedPath = join(
        dirname(sourcePath),
        `wrangler.${tag}.${basename(config).replace(/^wrangler\./, '')}`,
      );
      writeFileSync(generatedPath, stringify(parsed));
      paths.push(generatedPath);
    }
  } catch (error) {
    for (const path of paths) rmSync(path, { force: true });
    throw error;
  }

  return {
    paths,
    cleanup() {
      if (cleaned) return;
      cleaned = true;
      for (const path of paths) rmSync(path, { force: true });
    },
  };
}

function objectTable(value: unknown): TomlTable {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as TomlTable;
}
