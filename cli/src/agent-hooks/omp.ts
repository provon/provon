// Install the Oh-My-Pi (omp) Provon extensions. omp is a drop-in fork of Pi
// and loads the same `export default function (pi)` TypeScript extensions from
// `~/.omp/agent/extensions/*.ts` (global) and `<dir>/.omp/extensions/*.ts`
// (project). The generated modules reuse the Pi extension generator with the
// `omp` source token, so the runtime treats omp sessions as Pi-family evidence.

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

/**
 * OMP-specific filenames: OMP shares `$PI_CODING_AGENT_DIR` and the Pi
 * extension API, so reusing Pi's filenames would make the two targets overwrite
 * and uninstall each other's generated extensions in the same directory.
 */
export const OMP_HOOK_FILES: Record<HookComponent, string> = {
  guard: 'provon-omp-guard.ts',
  trace: 'provon-omp-trace.ts',
};

export const OMP_HOOK_MARKERS: Record<HookComponent, string> = {
  guard: 'Provon OMP guard extension',
  trace: 'Provon OMP trace extension',
};

function ompProjectRel(component: HookComponent): string {
  return `.omp/extensions/${OMP_HOOK_FILES[component]}`;
}

export interface OmpInstallOptions extends HookConfigOptions {
  /** Project-level install dir; omit for the global ~/.omp/agent. */
  projectDir?: string;
}

export interface OmpInstallResult {
  target: 'omp';
  component: HookComponent;
  extensionPath: string;
  scope: 'global' | 'project';
  notice?: string;
}

/** omp's config dir — `$PI_CODING_AGENT_DIR` when set, else ~/.omp/agent. */
export function ompAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR?.trim() || path.join(os.homedir(), '.omp', 'agent');
}

export function ompExtensionPath(projectDir: string | undefined, component: HookComponent): string {
  return projectDir
    ? path.join(projectDir, ompProjectRel(component))
    : path.join(ompAgentDir(), 'extensions', OMP_HOOK_FILES[component]);
}

/** Whether omp's global config location exists (never a project-level one). */
export function ompConfigPresent(): boolean {
  try {
    return fs.existsSync(ompAgentDir()) || fs.existsSync(path.join(os.homedir(), '.omp'));
  } catch {
    return false;
  }
}

export function installOmpHooks(
  opts: OmpInstallOptions,
  component: HookComponent,
): OmpInstallResult {
  const extensionPath = ompExtensionPath(opts.projectDir, component);
  fs.mkdirSync(path.dirname(extensionPath), { recursive: true });

  let env: Record<string, string>;
  if (component === 'guard') {
    env = guardHookConfigEnv(opts);
  } else if (opts.append) {
    env = {
      [CONFIG_ENV]: JSON.stringify([
        ...readExistingOmpConfig(extensionPath),
        { ...traceConfigElement(opts), append: '1' },
      ]),
    };
  } else {
    env = traceHookConfigEnv({}, { ...opts, append: false });
  }

  const spec = {
    target: 'omp' as const,
    label: 'omp',
    marker: OMP_HOOK_MARKERS[component],
    env,
    project: Boolean(opts.projectDir),
    component,
    logFile: 'omp-plugin.log',
    ownershipKey: `provon-omp-${component}-project-extension-loaded`,
  };
  writeOwnerOnlyFile(
    extensionPath,
    component === 'guard' ? buildPiFamilyGuardSource(spec) : buildPiFamilyTraceSource(spec),
  );

  if (opts.projectDir) {
    ensureGitignore(opts.projectDir, ompProjectRel(component));
  }

  return {
    target: 'omp',
    component,
    extensionPath,
    scope: opts.projectDir ? 'project' : 'global',
  };
}

function readExistingOmpConfig(extensionPath: string): TraceConfigElement[] {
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
export function uninstallOmpHooks(
  opts: { projectDir?: string },
  component: HookComponent,
): UninstallResult {
  const extensionPath = ompExtensionPath(opts.projectDir, component);
  let existed = false;
  let removed = 0;
  try {
    if (fs.existsSync(extensionPath)) {
      existed = true;
      const content = fs.readFileSync(extensionPath, 'utf8');
      if (content.includes(OMP_HOOK_MARKERS[component]) || content.includes(CONFIG_ENV)) {
        fs.unlinkSync(extensionPath);
        removed = 1;
      }
    }
  } catch {
    /* best-effort */
  }
  return {
    target: 'omp',
    path: extensionPath,
    scope: opts.projectDir ? 'project' : 'global',
    existed,
    removed,
  };
}
