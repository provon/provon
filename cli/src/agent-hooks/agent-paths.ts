/**
 * Single resolver for every hook target's injected files.
 *
 * Presentation identity lives in `@provon/agent-catalog`; this
 * module owns the filesystem side: which config/extension files a target
 * writes for a scope. `provon hook status` and the cross-target uniqueness test
 * both go through it so two different targets cannot silently share a file.
 */
import { antigravityHooksPath } from './antigravity.js';
import { claudeSettingsPath } from './claude.js';
import {
  codebuddySettingsPath,
  qoderSettingsPath,
  qwenSettingsPath,
  traeSettingsPath,
  workbuddySettingsPath,
} from './claude-format-hosts.js';
import { codexHooksPath } from './codex.js';
import { copilotHooksPath } from './copilot.js';
import { cursorHooksPath } from './cursor.js';
import { droidHooksPath } from './droid.js';
import { hermesConfigPath } from './hermes.js';
import type { TargetName } from './install-targets.js';
import { kimiConfigPath } from './kimi.js';
import type { HookComponent } from './merge.js';
import { minimaxHooksPath } from './minimax.js';
import { ompExtensionPath } from './omp.js';
import { opencodePluginPath } from './opencode.js';
import { piExtensionPath } from './pi.js';
import { zcodeConfigPath } from './zcode.js';

/**
 * Returns the config/extension file a target injects for one component, or
 * null when the target has no CLI hook file (dsh is managed as a plugin).
 */
export function hookComponentPath(
  target: TargetName,
  component: HookComponent,
  projectDir?: string,
  configDir?: string,
): string | null {
  switch (target) {
    case 'claude':
      return claudeSettingsPath(projectDir);
    case 'codex':
      return codexHooksPath(projectDir);
    case 'cursor':
      return cursorHooksPath(projectDir);
    case 'opencode':
      return opencodePluginPath(projectDir, component);
    case 'pi':
      return piExtensionPath(projectDir, component);
    case 'codebuddy':
      return codebuddySettingsPath(projectDir);
    case 'droid':
      return droidHooksPath(projectDir);
    case 'qwen':
      return qwenSettingsPath(projectDir);
    case 'qoder':
      return qoderSettingsPath(projectDir, configDir);
    case 'antigravity':
      return antigravityHooksPath(projectDir);
    case 'copilot':
      return copilotHooksPath(projectDir);
    case 'omp':
      return ompExtensionPath(projectDir, component);
    case 'hermes':
      return hermesConfigPath(projectDir);
    case 'kimi':
      return kimiConfigPath(projectDir);
    case 'zcode':
      return zcodeConfigPath(projectDir);
    case 'minimax':
      return minimaxHooksPath(projectDir);
    case 'trae':
      return traeSettingsPath(projectDir, configDir);
    case 'workbuddy':
      return workbuddySettingsPath(projectDir, configDir);
    case 'dsh':
      // dsh is managed by `provon plugin`, not the hook status surface.
      return null;
  }
}
