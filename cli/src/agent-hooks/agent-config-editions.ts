import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import type { AgentCatalogTarget } from '@provon/agent-catalog';

const EDITIONS = {
  qoder: {
    override: 'QODER_CONFIG_DIR',
    editions: [
      { edition: 'international', label: 'Qoder', directory: '.qoder' },
      { edition: 'cn', label: 'Qoder CN', directory: '.qoder-cn' },
    ],
  },
  trae: {
    override: 'TRAE_HOME',
    editions: [
      { edition: 'international', label: 'TRAE', directory: '.trae' },
      { edition: 'cn', label: 'TRAE CN', directory: '.trae-cn' },
    ],
  },
  workbuddy: {
    override: 'WORKBUDDY_CONFIG_DIR',
    editions: [
      { edition: 'cn', label: 'WorkBuddy', directory: '.workbuddy' },
      { edition: 'international', label: 'WorkBuddy AI', directory: '.workbuddy-ai' },
    ],
  },
} as const;

export type EditionTarget = keyof typeof EDITIONS;

export interface AgentConfigEdition {
  edition: string;
  label: string;
  configDir: string;
}

export function hasConfigEditions(target: AgentCatalogTarget): target is EditionTarget {
  return Object.hasOwn(EDITIONS, target);
}

/** Editions are paths a host actually reads, not a list of installed applications. */
export function agentConfigEditions(
  target: EditionTarget,
  home = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
): { editions: AgentConfigEdition[]; overrideEdition: string | null } {
  const definition = EDITIONS[target];
  const editions: AgentConfigEdition[] = definition.editions.map(
    ({ edition, label, directory }) => ({
      edition,
      label,
      configDir: path.join(home, directory),
    }),
  );
  const override = env[definition.override]?.trim();
  if (!override || !path.isAbsolute(override)) return { editions, overrideEdition: null };
  const configDir = path.resolve(override);
  const known = editions.find((edition) => edition.configDir === configDir);
  if (known) return { editions, overrideEdition: known.edition };
  // An override changing between scans must not silently retarget a pinned action
  // or cause Desktop to forget about an integration at the previous location.
  const edition = `custom-${createHash('sha256').update(configDir).digest('hex').slice(0, 16)}`;
  return {
    editions: [{ edition, label: 'Custom configuration', configDir }, ...editions],
    overrideEdition: edition,
  };
}
