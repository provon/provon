import { describe, expect, it, vi } from 'vitest';
import {
  defaultGuideConfiguration,
  hashBuiltinGuideId,
  type Guide,
} from '@provon/guides/definitions';
import type { GuideStore } from '@provon/guides/store';
import { GuidesService } from './guides-service.js';

const ORG = 'org_1';

function guide(overrides: Partial<Guide> = {}): Guide {
  return {
    id: hashBuiltinGuideId(ORG, 'file-naming'),
    key: 'file-naming',
    name: 'Code file naming',
    description: 'Check that source file names follow the naming convention.',
    status: 'enabled',
    configuration: defaultGuideConfiguration('file-naming'),
    ...overrides,
  };
}

function store(guides: Guide[]): GuideStore {
  return {
    ensureOrganization: vi.fn(async () => undefined),
    listGuides: vi.fn(async () => guides),
  };
}

describe('GuidesService', () => {
  it('renders enabled guides as context and a skill document', async () => {
    const service = new GuidesService({
      guideStore: store([
        guide(),
        guide({
          id: hashBuiltinGuideId(ORG, 'required-files'),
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

    const result = await service.getContext(ORG);

    expect(result.guides).toHaveLength(2);
    expect(result.context).toContain('Guides');
    expect(result.context).toContain('README.md');
    expect(result.skill).toContain('name: provon-guides');
  });

  it('renders custom guides with their scope and instruction', async () => {
    const service = new GuidesService({
      guideStore: store([
        guide({
          id: 'gudfcustomguide01',
          key: 'custom',
          name: 'Release notes',
          description: 'Summarize user-visible changes',
          configuration: {
            key: 'custom',
            title: 'Release notes',
            instruction: 'Summarize user-visible changes in the task response.',
            include: ['docs/**/*.md'],
            exclude: [],
          },
        }),
      ]),
    });

    const result = await service.getContext(ORG);

    expect(result.guides).toHaveLength(1);
    expect(result.context).toContain('Release notes (custom)');
    expect(result.context).toContain('Summarize user-visible changes in the task response.');
    expect(result.context).toContain('docs/**/*.md');
  });

  it('omits disabled guides and returns null context when no guide is actionable', async () => {
    const service = new GuidesService({
      guideStore: store([
        guide({ status: 'disabled' }),
        guide({
          id: hashBuiltinGuideId(ORG, 'required-files'),
          key: 'required-files',
          name: 'Required files',
          description: 'Check that the deliverable contains the files a delivery must include.',
          configuration: { key: 'required-files', files: [] },
        }),
      ]),
    });

    const result = await service.getContext(ORG);

    expect(result.guides).toHaveLength(1);
    expect(result.guides[0]!.key).toBe('required-files');
    expect(result.context).toBeNull();
    expect(result.skill).toBeNull();
  });
});
