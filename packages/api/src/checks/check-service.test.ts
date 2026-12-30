import { describe, expect, it, vi } from 'vitest';
import {
  defaultCheckRuleConfiguration,
  hashBuiltinCheckRuleId,
  type CheckRule,
} from '@provon/checks/rules/definitions';
import type { CheckRuleStore } from '@provon/checks/rules/store';
import { CheckService } from './check-service.js';

const PROJECT = 'project_1';

function rule(overrides: Partial<CheckRule> = {}): CheckRule {
  return {
    id: hashBuiltinCheckRuleId(PROJECT, 'file-naming'),
    key: 'file-naming',
    name: 'Code file naming',
    description: 'Check that source file names follow the naming convention.',
    status: 'enabled',
    configuration: defaultCheckRuleConfiguration('file-naming'),
    ...overrides,
  };
}

function store(rules: CheckRule[]): CheckRuleStore {
  return {
    ensureProject: vi.fn(async () => undefined),
    listRules: vi.fn(async () => rules),
    listEnabledRules: vi.fn(async () => rules.filter((entry) => entry.status === 'enabled')),
    getRule: vi.fn(async () => rules[0] ?? null),
    updateRuleConfiguration: vi.fn(async () => rules[0] ?? null),
    setRuleStatus: vi.fn(async () => rules[0] ?? null),
  };
}

describe('CheckService', () => {
  it('renders enabled rules as context and a skill document', async () => {
    const service = new CheckService({
      checkRuleStore: store([
        rule(),
        rule({
          id: hashBuiltinCheckRuleId(PROJECT, 'required-files'),
          key: 'required-files',
          name: 'Required files',
          description: 'Check that the deliverable contains the files a delivery must include.',
          configuration: {
            key: 'required-files',
            files: [{ pattern: 'README.md', nonEmpty: true }],
          },
        }),
      ]),
    });

    const result = await service.getContext(PROJECT);

    expect(result.rules).toHaveLength(2);
    expect(result.context).toContain('Project check rules');
    expect(result.context).toContain('README.md');
    expect(result.skill).toContain('name: provon-checks');
  });

  it('omits disabled rules and returns null context when no rule is actionable', async () => {
    const service = new CheckService({
      checkRuleStore: store([
        rule({ status: 'disabled' }),
        rule({
          id: hashBuiltinCheckRuleId(PROJECT, 'required-files'),
          key: 'required-files',
          name: 'Required files',
          description: 'Check that the deliverable contains the files a delivery must include.',
          configuration: { key: 'required-files', files: [] },
        }),
      ]),
    });

    const result = await service.getContext(PROJECT);

    expect(result.rules).toHaveLength(1);
    expect(result.rules[0]!.key).toBe('required-files');
    expect(result.context).toBeNull();
    expect(result.skill).toBeNull();
  });
});
