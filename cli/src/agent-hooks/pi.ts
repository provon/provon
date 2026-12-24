// Install the Pi Provon extensions. Like OpenCode/dsh (and unlike Claude/Codex's
// JSON hook files), Pi's extension API *is* the hook extension point, so install
// here means GENERATING self-contained modules with the Provon env baked in: Pi
// auto-discovers `~/.pi/agent/extensions/*.ts` (global) and
// `<dir>/.pi/extensions/*.ts` (project, only after the project is trusted).
//
//   - provon-guard.ts: `tool_call` asks Provon for a synchronous decision and
//     returns `{ block: true }` on deny.
//   - provon-trace.ts: on tool result/end, turn end, settle, and shutdown,
//     pipes session identity/file to `provon hook invoke pi <hook>`; the CLI
//     reads the nested Pi session JSONL when no explicit file is provided.
//
// Guard and trace install independently, so each writes (and uninstalls) only its
// own file. Idempotency: the generated file carries a component marker; install
// overwrites only our own file, uninstall removes it only when the marker is
// present. `--append` grows the baked trace config array and is trace-only.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CONFIG_ENV,
  ensureGitignore,
  guardHookConfigEnv,
  traceConfigElement,
  traceHookConfigEnv,
  writeOwnerOnlyFile,
  type HookComponent,
  type HookConfigOptions,
  type TraceConfigElement,
  type UninstallResult,
} from './merge.js';
import { buildPiFamilyGuardSource, buildPiFamilyTraceSource } from './pi-extensions.js';

export const PI_HOOK_FILES: Record<HookComponent, string> = {
  guard: 'provon-guard.ts',
  trace: 'provon-trace.ts',
};

export const PI_HOOK_MARKERS: Record<HookComponent, string> = {
  guard: 'Provon Pi guard extension',
  trace: 'Provon Pi trace extension',
};

/** Project-level extension path, relative to the project root (also the .gitignore entry). */
function piProjectRel(component: HookComponent): string {
  return `.pi/extensions/${PI_HOOK_FILES[component]}`;
}

export interface PiInstallOptions extends HookConfigOptions {
  /** Project-level install dir; omit for the global ~/.pi/agent. */
  projectDir?: string;
}

export interface PiInstallResult {
  target: 'pi';
  component: HookComponent;
  extensionPath: string;
  scope: 'global' | 'project';
  notice?: string;
}

/** Pi's config dir — `$PI_CODING_AGENT_DIR` when set, else ~/.pi/agent. */
export function piAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR?.trim() || path.join(os.homedir(), '.pi', 'agent');
}

export function piExtensionPath(projectDir: string | undefined, component: HookComponent): string {
  return projectDir
    ? path.join(projectDir, piProjectRel(component))
    : path.join(piAgentDir(), 'extensions', PI_HOOK_FILES[component]);
}

/**
 * Whether Pi's GLOBAL config location exists (`~/.pi/agent` — or
 * $PI_CODING_AGENT_DIR — or the `~/.pi` dir above it). Always the GLOBAL
 * location, never a `--project-dir` one. ORed with `which pi` by the
 * install-hooks gate.
 */
export function piConfigPresent(): boolean {
  try {
    return fs.existsSync(piAgentDir()) || fs.existsSync(path.join(os.homedir(), '.pi'));
  } catch {
    return false;
  }
}

export function installPiHooks(opts: PiInstallOptions, component: HookComponent): PiInstallResult {
  const extensionPath = piExtensionPath(opts.projectDir, component);
  const dir = path.dirname(extensionPath);
  fs.mkdirSync(dir, { recursive: true });

  let env: Record<string, string>;
  if (component === 'guard') {
    env = guardHookConfigEnv(opts);
  } else if (opts.append) {
    env = {
      [CONFIG_ENV]: JSON.stringify([
        ...readExistingPiConfig(extensionPath),
        { ...traceConfigElement(opts), append: '1' },
      ]),
    };
  } else {
    env = traceHookConfigEnv({}, { ...opts, append: false });
  }

  const target = 'pi' as const;
  const spec = {
    target,
    label: 'Pi',
    marker: PI_HOOK_MARKERS[component],
    env,
    project: Boolean(opts.projectDir),
    component,
    logFile: 'pi-plugin.log',
    ownershipKey: `provon-pi-${component}-project-extension-loaded`,
  };
  writeOwnerOnlyFile(
    extensionPath,
    component === 'guard' ? buildPiFamilyGuardSource(spec) : buildPiFamilyTraceSource(spec),
  );

  if (opts.projectDir) {
    ensureGitignore(opts.projectDir, piProjectRel(component));
  }

  return {
    target: 'pi',
    component,
    extensionPath,
    scope: opts.projectDir ? 'project' : 'global',
  };
}

/** Read existing PROVON_TRACE_CONFIG from a previously generated Pi trace extension (for --append). */
function readExistingPiConfig(extensionPath: string): TraceConfigElement[] {
  try {
    const source = fs.readFileSync(extensionPath, 'utf8');
    const m = source.match(/const PROVON_ENV = ([\s\S]*?);\nconst PROJECT/);
    if (!m) return [];
    const env = JSON.parse(m[1]!);
    const rawConfig = env[CONFIG_ENV];
    if (!rawConfig) return [];
    const parsed = JSON.parse(rawConfig);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

/** Remove our generated extension file for one component (only when it carries the marker). */
export function uninstallPiHooks(
  opts: { projectDir?: string },
  component: HookComponent,
): UninstallResult {
  const extensionPath = piExtensionPath(opts.projectDir, component);
  let existed = false;
  let removed = 0;
  try {
    if (fs.existsSync(extensionPath)) {
      existed = true;
      const content = fs.readFileSync(extensionPath, 'utf8');
      if (content.includes(PI_HOOK_MARKERS[component]) || content.includes(CONFIG_ENV)) {
        fs.unlinkSync(extensionPath);
        removed = 1;
      }
    }
  } catch {
    /* best-effort */
  }
  return {
    target: 'pi',
    path: extensionPath,
    scope: opts.projectDir ? 'project' : 'global',
    existed,
    removed,
  };
}
