// Coding-agent target selection and per-target install/uninstall dispatch shared
// by the guard and trace hook commands. Each command owns a HookComponent; the
// per-target installers keep guard and trace entries independent.

import { execSync } from 'node:child_process';
import type { HookComponent, HookConfigOptions, UninstallResult } from './merge.js';
import { claudeConfigPresent, installClaudeHooks, uninstallClaudeHooks } from './claude.js';
import { codexConfigPresent, installCodexHooks, uninstallCodexHooks } from './codex.js';
import { cursorConfigPresent, installCursorHooks, uninstallCursorHooks } from './cursor.js';
import { dshConfigPresent } from './dsh.js';
import { installOpencodeHooks, opencodeConfigPresent, uninstallOpencodeHooks } from './opencode.js';
import { installPiHooks, piConfigPresent, uninstallPiHooks } from './pi.js';

export type TargetName = 'claude' | 'codex' | 'opencode' | 'dsh' | 'cursor' | 'pi';

export const ALL_TARGETS: TargetName[] = ['claude', 'codex', 'opencode', 'dsh', 'cursor', 'pi'];

/**
 * Hosts that install the CLI Agent Hook (one unified decision + evidence
 * integration). dsh is intentionally absent: it is served by the in-process
 * `@provon/dsh` plugin managed by `provon plugin install dsh`.
 */
export const HOOK_TARGETS: TargetName[] = ['claude', 'codex', 'opencode', 'cursor', 'pi'];

/**
 * Hook agent ids deliberately follow the Gateway setup vocabulary
 * (`claude-code`, …) and add Cursor, which has no Gateway adapter but does
 * support hook installation. `deepseek-harness` is a plugin target, not a hook
 * target, and is rejected with a pointer to `provon plugin install dsh`.
 */
export const HOOK_AGENT_TARGETS: Record<string, TargetName> = {
  'claude-code': 'claude',
  codex: 'codex',
  cursor: 'cursor',
  opencode: 'opencode',
  pi: 'pi',
};

export const HOOK_AGENT_IDS = Object.keys(HOOK_AGENT_TARGETS);

/** Agent id accepted by the plugin surface for DeepSeek Harness. */
export const DSH_AGENT_ID = 'deepseek-harness';

export function hookAgentId(target: TargetName): string {
  return HOOK_AGENT_IDS.find((id) => HOOK_AGENT_TARGETS[id] === target) ?? target;
}

function commandAvailable(name: string): boolean {
  try {
    execSync(`command -v ${name}`, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const targetDetectors: Record<TargetName, () => boolean> = {
  claude: () => claudeConfigPresent() || commandAvailable('claude'),
  codex: () => codexConfigPresent() || commandAvailable('codex'),
  opencode: () => opencodeConfigPresent() || commandAvailable('opencode'),
  dsh: () => dshConfigPresent() || commandAvailable('dsh'),
  cursor: () =>
    cursorConfigPresent() || commandAvailable('cursor-agent') || commandAvailable('agent'),
  pi: () => piConfigPresent() || commandAvailable('pi'),
};

const undetectedReason: Record<TargetName, string> = {
  claude: 'No ~/.claude directory or ~/.claude.json found, and the claude command is not on PATH',
  codex: 'No ~/.codex directory found, and the codex command is not on PATH',
  opencode:
    'No ~/.config/opencode or ~/.local/share/opencode directory found, and the opencode command is not on PATH',
  dsh: 'No ~/.dsh directory ($DSH_HOME) found, and the dsh command is not on PATH',
  cursor: 'No ~/.cursor directory found, and the cursor-agent / agent command is not on PATH',
  pi: 'No ~/.pi/agent or ~/.pi directory ($PI_CODING_AGENT_DIR) found, and the pi command is not on PATH',
};

export function targetDetected(target: TargetName): boolean {
  return targetDetectors[target]();
}

export function targetUndetectedReason(target: TargetName): string {
  return undetectedReason[target];
}

export function installHookTarget(input: {
  target: TargetName;
  component: HookComponent;
  opts: HookConfigOptions;
  projectDir?: string;
}): Record<string, unknown> {
  const common = { ...input.opts, projectDir: input.projectDir };
  switch (input.target) {
    case 'claude':
      return installClaudeHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'codex':
      return installCodexHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'opencode':
      return installOpencodeHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'cursor':
      return installCursorHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'pi':
      return installPiHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'dsh':
      // dsh is converged on the @provon/dsh bundle; runHookSetup handles it
      // with bundle guidance and never reaches the per-target installer.
      throw new Error('dsh uses the @provon/dsh bundle instead of generated CLI hooks');
  }
}

export function uninstallHookTarget(
  target: TargetName,
  component: HookComponent,
  projectDir?: string,
): UninstallResult {
  switch (target) {
    case 'claude':
      return uninstallClaudeHooks({ projectDir }, component);
    case 'codex':
      return uninstallCodexHooks({ projectDir }, component);
    case 'opencode':
      return uninstallOpencodeHooks({ projectDir }, component);
    case 'dsh':
      // dsh has no generated Agent Hook; it is managed by `provon plugin`.
      throw new Error('dsh is managed by `provon plugin uninstall dsh`, not Agent Hooks.');
    case 'cursor':
      return uninstallCursorHooks({ projectDir }, component);
    case 'pi':
      return uninstallPiHooks({ projectDir }, component);
  }
}
