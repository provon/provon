import { describe, expect, it } from 'vitest';
import {
  defaultCheckRuleConfiguration,
  hashBuiltinCheckRuleId,
  type CheckRule,
  type CheckRuleKey,
} from './definitions.js';
import { renderCheckContext, renderCheckSkill } from './context.js';

function rule(key: CheckRuleKey, overrides: Partial<CheckRule> = {}): CheckRule {
  return {
    id: hashBuiltinCheckRuleId('project-1', key),
    key,
    name: key,
    description: key,
    status: 'enabled',
    configuration: defaultCheckRuleConfiguration(key),
    ...overrides,
  };
}

describe('renderCheckContext', () => {
  it('renders actionable enabled rules as agent instructions', () => {
    const text = renderCheckContext([
      rule('file-naming', {
        configuration: {
          key: 'file-naming',
          include: ['src/**/*.ts'],
          exclude: ['**/*.test.ts'],
          convention: 'kebab-case',
          regex: null,
        },
      }),
      rule('required-files', {
        configuration: {
          key: 'required-files',
          files: [{ pattern: 'README.md', nonEmpty: true }],
        },
      }),
    ]);
    expect(text).toContain('Project check rules');
    expect(text).toContain('apply the rules that fit your current task');
    expect(text).toContain('kebab-case');
    expect(text).toContain('README.md');
    expect(text).not.toContain('provon check report');
  });

  it('skips disabled rules and rules without actionable criteria', () => {
    expect(renderCheckContext([rule('required-files')])).toBeNull();
    expect(renderCheckContext([rule('file-naming', { status: 'disabled' })])).toBeNull();
  });

  it('renders a bounded skill document with frontmatter', () => {
    const skill = renderCheckSkill([
      rule('docs-structure', {
        configuration: {
          key: 'docs-structure',
          include: ['**/*.md'],
          requiredHeadings: ['Overview', 'Verification'],
        },
      }),
    ]);
    expect(skill).toContain('name: provon-checks');
    expect(skill).toContain('Required Markdown headings');
    expect(skill).toContain('Verification');
  });
});
