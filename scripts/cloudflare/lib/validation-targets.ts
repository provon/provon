import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface WorkerConfigTarget {
  name: string;
  exampleConfig: string;
  localConfig: string;
}

export interface WorkerValidationTarget extends WorkerConfigTarget {
  gzipKiB: number;
  forbiddenInputs?: readonly string[];
  forbiddenInputPatterns?: readonly string[];
}

interface ReleaseComponent {
  id: string;
  kind: string;
  configTemplate?: string;
  validation?: Omit<WorkerValidationTarget, keyof WorkerConfigTarget>;
}

/** Release graph owns component membership, config paths, budgets and boundaries. */
export function createWorkerTargets(components: readonly ReleaseComponent[]): {
  configs: WorkerConfigTarget[];
  validation: WorkerValidationTarget[];
} {
  const configs: WorkerConfigTarget[] = [];
  const validation: WorkerValidationTarget[] = [];
  const ids = new Set<string>();
  for (const component of components) {
    if (!['worker', 'container-backing-warehouse'].includes(component.kind)) continue;
    if (ids.has(component.id)) throw new Error(`Duplicate Worker component: ${component.id}`);
    ids.add(component.id);
    if (!component.configTemplate?.endsWith('.example.toml')) {
      throw new Error(`Worker ${component.id} requires an example config in release graph.`);
    }
    const target = {
      name: component.id,
      exampleConfig: component.configTemplate,
      localConfig: component.configTemplate.replace(/\.example\.toml$/, '.toml'),
    };
    configs.push(target);
    if (component.kind === 'worker' || component.validation) {
      const policy = component.validation;
      if (!policy || !Number.isFinite(policy.gzipKiB) || policy.gzipKiB <= 0) {
        throw new Error(`Worker ${component.id} requires a positive gzip budget in release graph.`);
      }
      validation.push({ ...policy, ...target });
    }
  }
  return { configs, validation };
}

const releaseGraph = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../release/graph.json', import.meta.url)), 'utf8'),
) as { components: ReleaseComponent[] };
const targets = createWorkerTargets(releaseGraph.components);
export const workerConfigTargets = targets.configs;
export const workerValidationTargets = targets.validation;
