import { describe, expect, it } from 'vitest';
import {
  AGENT_CATALOG,
  agentCatalogEntry,
  agentDisplayLabel,
  type AgentCatalogEntry,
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
      { bundleId: 'com.openai.codex', compatibility: 'unverified' },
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
});
