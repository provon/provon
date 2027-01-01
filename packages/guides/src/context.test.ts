import { describe, expect, it } from 'vitest';
import {
  defaultGuideConfiguration,
  hashBuiltinGuideId,
  newGuideId,
  type Guide,
  type GuideKey,
} from './definitions.js';
import { renderGuidesContext, renderGuideSkill } from './context.js';

function guide(key: GuideKey, overrides: Partial<Guide> = {}): Guide {
  return {
    id: key === 'custom' ? newGuideId() : hashBuiltinGuideId('org-1', key),
    key,
    name: key,
    description: key,
    status: 'enabled',
    configuration: defaultGuideConfiguration(key),
    ...overrides,
  };
}

describe('renderGuidesContext', () => {
  it('renders actionable enabled guides as agent instructions', () => {
    const text = renderGuidesContext([
      guide('file-naming', {
        configuration: {
          key: 'file-naming',
          include: ['src/**/*.ts'],
          exclude: ['**/*.test.ts'],
          convention: 'kebab-case',
          regex: null,
        },
      }),
      guide('required-files', {
        configuration: {
          key: 'required-files',
          files: [{ pattern: 'README.md', nonEmpty: true }],
        },
      }),
    ]);
    expect(text).toContain('Guides (apply the guides that fit your current task):');
    expect(text).toContain('kebab-case');
    expect(text).toContain('README.md');
    expect(text).not.toContain('provon guides report');
  });

  it('renders a custom guide with its scope and instruction', () => {
    const text = renderGuidesContext([
      guide('custom', {
        name: 'Release notes',
        configuration: {
          key: 'custom',
          title: 'Release notes',
          instruction: 'Summarize user-visible changes.',
          include: ['docs/**/*.md'],
          exclude: ['docs/internal/**'],
        },
      }),
    ]);
    expect(text).toContain('- Release notes (custom):');
    expect(text).toContain(
      'Applies to files matching `docs/**/*.md`, excluding `docs/internal/**`.',
    );
    expect(text).toContain('Summarize user-visible changes.');
  });

  it('skips disabled guides and guides without actionable criteria', () => {
    expect(renderGuidesContext([guide('required-files')])).toBeNull();
    expect(renderGuidesContext([guide('file-naming', { status: 'disabled' })])).toBeNull();
    expect(renderGuidesContext([guide('custom')])).toBeNull();
  });

  it('renders a bounded skill document with frontmatter', () => {
    const skill = renderGuideSkill([
      guide('docs-structure', {
        configuration: {
          key: 'docs-structure',
          include: ['**/*.md'],
          requiredHeadings: ['Overview', 'Verification'],
        },
      }),
    ]);
    expect(skill).toContain('name: provon-guides');
    expect(skill).toContain('# Guides');
    expect(skill).toContain('Required Markdown headings');
    expect(skill).toContain('Verification');
  });
});
