import { describe, expect, it } from 'vitest';
import {
  AGENT_CATALOG,
  agentCatalogEntry,
  agentCatalogEntryByTarget,
  agentDisplayLabel,
  validateTaskRunnerLaunchArguments,
  type AgentCatalogEntry,
  type DispatchableAgentId,
} from './catalog.js';

describe('AGENT_CATALOG', () => {
  it('keeps agent ids, targets, canonical sources, labels, icons and source tokens unique', () => {
    const ids = AGENT_CATALOG.map((entry) => entry.id);
    const targets = AGENT_CATALOG.map((entry) => entry.target);
    const canonicalSources = AGENT_CATALOG.map((entry) => entry.source);
    const labels = AGENT_CATALOG.map((entry) => entry.label);
    const icons = AGENT_CATALOG.map((entry) => entry.icon);
    const sources = AGENT_CATALOG.flatMap((entry) => entry.sources);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(targets).size).toBe(targets.length);
    expect(new Set(canonicalSources).size).toBe(canonicalSources.length);
    expect(new Set(labels).size).toBe(labels.length);
    expect(new Set(icons).size).toBe(icons.length);
    expect(new Set(sources).size).toBe(sources.length);
    for (const entry of AGENT_CATALOG) {
      expect(entry.sources).toContain(entry.source);
    }
  });

  it('resolves ids and source aliases to one display name', () => {
    expect(agentDisplayLabel('claude-code')).toBe('Claude Code');
    expect(agentDisplayLabel('claude')).toBe('Claude Code');
    expect(agentDisplayLabel('cursor-agent')).toBe('Cursor');
    expect(agentDisplayLabel('dsh')).toBe('DeepSeek Harness');
    expect(agentDisplayLabel('codebuddy')).toBe('CodeBuddy');
    expect(agentCatalogEntry('codebuddy')?.detail).toBe('CLI');
    expect(agentDisplayLabel('workbuddy')).toBe('WorkBuddy');
    expect(agentCatalogEntry('workbuddy')?.detail).toBe('Desktop app');
    expect(agentDisplayLabel('qoder')).toBe('Qoder');
    expect(agentDisplayLabel('qoder-cn')).toBeUndefined();
  });

  it('gives each integration unambiguous local discovery candidates', () => {
    const entries: readonly AgentCatalogEntry[] = AGENT_CATALOG;
    const commandNames = new Set<string>();
    const bundleIds = new Set<string>();
    for (const { discovery } of entries) {
      const { commands, macApplications } = discovery;
      expect(commands.length + macApplications.length).toBeGreaterThan(0);
      for (const { name, defaultLocations } of commands) {
        expect(name).toMatch(/^[a-z][a-z0-9-]*$/);
        expect(commandNames.has(name)).toBe(false);
        commandNames.add(name);
        for (const { base, path } of defaultLocations ?? []) {
          expect(path.startsWith('/')).toBe(base === 'absolute');
          expect(path.split('/')).not.toContain('..');
          expect(path.split('/').at(-1)).toMatch(new RegExp(`^${name}(\\.exe)?$`));
        }
      }
      for (const { bundleId, executablePaths } of macApplications) {
        expect(bundleId).toMatch(/^[a-z\d-]+(?:\.[a-z\d-]+)+$/);
        expect(bundleIds.has(bundleId)).toBe(false);
        bundleIds.add(bundleId);
        for (const path of executablePaths ?? []) {
          expect(path).toMatch(/^Contents\//);
          expect(path.split('/')).not.toContain('..');
        }
      }
    }
    expect(commandNames.has('agent')).toBe(false);
  });

  it('preserves edition, compatibility and executable location as distinct facts', () => {
    expect(agentCatalogEntry('qoder')?.discovery.commands).toEqual([
      { name: 'qodercli', edition: 'international' },
      { name: 'qoderclicn', edition: 'cn' },
    ]);
    expect(agentCatalogEntry('workbuddy')?.discovery.macApplications).toMatchObject([
      { edition: 'cn', bundleId: 'com.workbuddy.workbuddy', compatibility: 'supported' },
      {
        edition: 'international',
        bundleId: 'com.workbuddy.workbuddy-ai',
        compatibility: 'supported',
      },
    ]);
    expect(agentCatalogEntry('codex')?.discovery.macApplications).toMatchObject([
      {
        bundleId: 'com.openai.codex',
        compatibility: 'supported',
        executablePaths: ['Contents/Resources/codex-cli/bin/codex'],
      },
    ]);
    expect(agentCatalogEntry('dsh')?.discovery.macApplications).toMatchObject([
      { bundleId: 'com.deepseek.dsh', executablePaths: ['Contents/Resources/runtime/cli/bin/dsh'] },
    ]);
    expect(
      agentCatalogEntry('antigravity')?.discovery.commands[0]?.defaultLocations,
    ).toContainEqual({
      platform: 'darwin',
      base: 'home',
      path: '.local/bin/agy',
    });
  });

  it('resolves targets to the same entries as ids and source tokens', () => {
    for (const entry of AGENT_CATALOG) {
      expect(agentCatalogEntryByTarget(entry.target)).toBe(entry);
      expect(agentCatalogEntry(entry.target)).toBe(entry);
      expect(agentCatalogEntry(entry.source)).toBe(entry);
    }
    expect(agentCatalogEntryByTarget('future-agent')).toBeUndefined();
  });

  it('declares hook capabilities on every entry and keeps them consistent with the integration', () => {
    const guardReplies = new Set([
      'hook-specific-output',
      'cursor-permission',
      'antigravity-decision',
      'copilot-permission',
      'hermes-action',
      'opencode-decision',
      'dsh-kind',
      'pi-block',
    ]);
    for (const entry of AGENT_CATALOG) {
      const { capabilities } = entry;
      expect(guardReplies.has(capabilities.guardReply), entry.id).toBe(true);
      if (entry.integration === 'plugin') {
        expect(capabilities.hookConfig, entry.id).toBe('plugin');
        expect(capabilities.hookStorage, entry.id).toBe('plugin');
      } else {
        expect(capabilities.hookConfig, entry.id).not.toBe('plugin');
        expect(capabilities.hookStorage, entry.id).not.toBe('plugin');
      }
    }
    expect(agentCatalogEntry('claude-code')?.capabilities.askConfirmation).toBe(true);
    expect(agentCatalogEntry('claude-code')?.capabilities.sessionContextOutput).toBe(true);
    expect(agentCatalogEntry('codex')?.capabilities.sessionContextOutput).toBe(true);
    expect(agentCatalogEntry('kimi')?.capabilities.askConfirmation).toBe(false);
    expect(agentCatalogEntry('kimi')?.capabilities.hookConfig).toBe('global');
    expect(agentCatalogEntry('hermes')?.capabilities.hookConfig).toBe('global');
    expect(
      AGENT_CATALOG.filter((entry) => entry.capabilities.explicitAllowReply).map(
        (entry) => entry.id,
      ),
    ).toEqual(['antigravity']);
    expect(
      AGENT_CATALOG.filter((entry) => entry.capabilities.hookStorage === 'extension-file').map(
        (entry) => entry.id,
      ),
    ).toEqual(['opencode', 'pi', 'omp']);
  });

  it('declares a complete headless launch profile for every dispatchable agent', () => {
    const ids: DispatchableAgentId[] = AGENT_CATALOG.flatMap((entry) =>
      entry.launch ? [entry.id as DispatchableAgentId] : [],
    );
    expect(ids).toEqual(['claude-code', 'codex', 'pi', 'deepseek-harness']);
    const profiles = AGENT_CATALOG.flatMap((entry) => (entry.launch ? [entry.launch] : []));
    const discoveries = new Set(['claude-control-request', 'codex-app-server', 'none']);
    for (const profile of profiles) {
      expect(profile.fallbackModels.length).toBeGreaterThan(0);
      expect(discoveries.has(profile.modelDiscovery)).toBe(true);
      expect(profile.reservedArguments.length).toBeGreaterThan(0);
      const modelIds = profile.fallbackModels.map((model) => model.id);
      expect(new Set(modelIds).size).toBe(modelIds.length);
      for (const model of profile.fallbackModels) {
        expect(model.id.length).toBeGreaterThan(0);
        expect(model.label.length).toBeGreaterThan(0);
        expect(new Set(model.reasoningEfforts).size).toBe(model.reasoningEfforts.length);
      }
    }
    expect(agentCatalogEntry('claude-code')?.launch).toMatchObject({
      modelDiscovery: 'claude-control-request',
      resume: true,
      permission: 'accept-edits',
      stream: 'claude-stream-json',
    });
    expect(agentCatalogEntry('codex')?.launch).toMatchObject({
      modelDiscovery: 'codex-app-server',
      resume: false,
      permission: 'workspace-write',
      stream: 'codex-exec-json',
    });
    expect(agentCatalogEntry('deepseek-harness')?.launch).toMatchObject({
      modelDiscovery: 'none',
      resume: true,
      permission: 'workspace-write',
      stream: 'dsh-headless-json',
    });
    expect(agentCatalogEntry('pi')?.launch).toMatchObject({
      modelDiscovery: 'none',
      resume: false,
      permission: 'none',
      stream: 'pi-json',
    });
  });

  it('rejects reserved launch flags and attached values but keeps unrelated extra arguments', () => {
    expect(validateTaskRunnerLaunchArguments('codex', ['--model', 'gpt-5'])).toMatch(/managed/u);
    expect(validateTaskRunnerLaunchArguments('codex', ['-mgpt-5'])).toMatch(/-m/u);
    expect(validateTaskRunnerLaunchArguments('codex', ['-c', 'model=x'])).toMatch(/-c/u);
    expect(validateTaskRunnerLaunchArguments('claude-code', ['--resume=id'])).toMatch(/managed/u);
    expect(validateTaskRunnerLaunchArguments('deepseek-harness', ['--patch', 'x'])).toMatch(
      /managed/u,
    );
    expect(
      validateTaskRunnerLaunchArguments('codex', ['--verbose', '--config', 'theme=dark']),
    ).toBeNull();
    expect(validateTaskRunnerLaunchArguments('cursor', [])).toMatch(/does not support/u);
  });
});
