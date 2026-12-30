import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AGENT_CATALOG,
  type AgentCatalogEntry,
  type AgentCatalogTarget,
} from '@provon/agent-catalog';
import { agentConfigEditions, hasConfigEditions } from './agent-config-editions.js';
import { antigravityConfigPresent } from './antigravity.js';
import { claudeConfigPresent } from './claude.js';
import { codebuddyConfigPresent, qwenConfigPresent } from './claude-format-hosts.js';
import { codexConfigPresent } from './codex.js';
import { copilotConfigPresent } from './copilot.js';
import { cursorConfigPresent } from './cursor.js';
import { droidConfigPresent } from './droid.js';
import { dshConfigPresent } from './dsh.js';
import { hermesConfigPresent } from './hermes.js';
import { kimiConfigPresent } from './kimi.js';
import { executableFile, findAgentCommand } from './local-executables.js';
import { indexMacApplications } from './mac-applications.js';
import { minimaxConfigPresent } from './minimax.js';
import { ompConfigPresent } from './omp.js';
import { opencodeConfigPresent } from './opencode.js';
import { piConfigPresent } from './pi.js';
import { zcodeConfigPresent } from './zcode.js';

export type AgentPresence = 'installed' | 'config-only' | 'not-found';

export interface AgentEditionDiscovery {
  edition: string;
  label: string;
  configDir: string;
  presence: AgentPresence;
  connectable: boolean;
}

export interface AgentDiscoveryResult {
  presence: AgentPresence;
  connectable: boolean;
  editions: AgentEditionDiscovery[];
  selectedEdition: string | null;
  /** Executable resolved for operations that require the host CLI. Never run during discovery. */
  cli: string | null;
}

interface AgentDiscoveryOptions {
  scanApplications?: typeof indexMacApplications;
  locateCommand?: typeof findAgentCommand;
}

const configPresent = {
  antigravity: antigravityConfigPresent,
  claude: claudeConfigPresent,
  codebuddy: codebuddyConfigPresent,
  codex: codexConfigPresent,
  copilot: copilotConfigPresent,
  cursor: cursorConfigPresent,
  droid: droidConfigPresent,
  dsh: dshConfigPresent,
  hermes: hermesConfigPresent,
  kimi: kimiConfigPresent,
  minimax: minimaxConfigPresent,
  omp: ompConfigPresent,
  opencode: opencodeConfigPresent,
  pi: piConfigPresent,
  qwen: qwenConfigPresent,
  zcode: zcodeConfigPresent,
} satisfies Record<Exclude<AgentCatalogTarget, 'qoder' | 'trae' | 'workbuddy'>, () => boolean>;

interface ExecutableEvidence {
  edition: string | undefined;
  compatible: boolean;
  cli: string | null;
}

function presence(installed: boolean, configured: boolean): AgentPresence {
  return installed ? 'installed' : configured ? 'config-only' : 'not-found';
}

function directoryExists(directory: string): boolean {
  try {
    return fs.statSync(directory, { throwIfNoEntry: false })?.isDirectory() === true;
  } catch {
    return false;
  }
}

function discoverEditions(
  target: 'qoder' | 'trae' | 'workbuddy',
  evidence: readonly ExecutableEvidence[],
  home: string,
  env: NodeJS.ProcessEnv,
  cli: string | null,
): AgentDiscoveryResult {
  const { editions: configEditions, overrideEdition } = agentConfigEditions(target, home, env);
  const editions = configEditions.map<AgentEditionDiscovery>((edition) => {
    const matches = evidence.filter(
      (proof) =>
        // Evidence without an edition (for example the shared `trae` CLI) only
        // proves the product exists, so it is compatible with every edition and
        // forces an explicit edition choice instead of blocking installation.
        proof.edition === undefined ||
        proof.edition === edition.edition ||
        // A recognized app or CLI can use a user-specified configuration root.
        edition.edition === overrideEdition,
    );
    return {
      ...edition,
      presence: presence(matches.length > 0, directoryExists(edition.configDir)),
      connectable:
        (overrideEdition === null || edition.edition === overrideEdition) &&
        matches.some((proof) => proof.compatible),
    };
  });
  const aggregatePresence = presence(
    evidence.length > 0,
    editions.some((edition) => edition.presence === 'config-only'),
  );
  const connectable = editions.filter((edition) => edition.connectable);
  return {
    presence: aggregatePresence,
    // True when at least one edition can be connected; null selectedEdition then requires a choice.
    connectable: connectable.length > 0,
    editions,
    selectedEdition: overrideEdition ?? (connectable.length === 1 ? connectable[0]!.edition : null),
    cli,
  };
}

/** One filesystem inventory per invocation, evaluated only when a target is requested. */
export function createAgentDiscovery({
  scanApplications = indexMacApplications,
  locateCommand = findAgentCommand,
}: AgentDiscoveryOptions = {}) {
  const home = os.homedir();
  const platform = os.platform();
  const env = { ...process.env };
  const entries = new Map<AgentCatalogTarget, AgentCatalogEntry>(
    AGENT_CATALOG.map((entry) => [entry.target, entry]),
  );
  const bundleIds = new Set(
    [...entries.values()].flatMap(({ discovery }) =>
      discovery.macApplications.map(({ bundleId }) => bundleId),
    ),
  );
  let macApps: ReadonlyMap<string, readonly string[]> | undefined;
  const resolved = new Map<AgentCatalogTarget, AgentDiscoveryResult>();

  function resolve(target: AgentCatalogTarget): AgentDiscoveryResult {
    const cached = resolved.get(target);
    if (cached) return cached;
    const entry = entries.get(target)!;
    const executableEvidence: ExecutableEvidence[] = [];
    for (const command of entry.discovery.commands) {
      const cli = locateCommand(command, platform, home, env);
      if (cli) executableEvidence.push({ edition: command.edition, compatible: true, cli });
    }
    if (platform === 'darwin' && entry.discovery.macApplications.length > 0) {
      macApps ??= scanApplications(bundleIds, [path.join(home, 'Applications'), '/Applications']);
      for (const app of entry.discovery.macApplications) {
        for (const bundle of macApps.get(app.bundleId) ?? []) {
          const cli =
            app.executablePaths
              ?.map((file) => path.join(bundle, file))
              .find((file) => executableFile(file)) ?? null;
          executableEvidence.push({
            edition: app.edition,
            compatible:
              app.compatibility === 'supported' &&
              (app.executablePaths?.length ? cli !== null : entry.integration === 'hook' || !!cli),
            cli,
          });
        }
      }
    }
    const cli = executableEvidence.find((proof) => proof.compatible && proof.cli)?.cli ?? null;
    const result = hasConfigEditions(target)
      ? discoverEditions(target, executableEvidence, home, env, cli)
      : {
          presence: presence(executableEvidence.length > 0, configPresent[target]()),
          connectable: executableEvidence.some((proof) => proof.compatible),
          editions: [],
          selectedEdition: null,
          cli,
        };
    resolved.set(target, result);
    return result;
  }

  return { resolve };
}
