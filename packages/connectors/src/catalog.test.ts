import { describe, expect, it } from 'vitest';
import { projectConnectorKinds, isProjectConnectorKind } from './catalog.js';

describe('projectConnectorKinds', () => {
  it('lists every supported connector kind', () => {
    expect(projectConnectorKinds).toEqual(['github', 'gitlab', 'linear', 'jira', 'huggingface']);
    for (const kind of projectConnectorKinds) expect(isProjectConnectorKind(kind)).toBe(true);
  });

  it('rejects unknown values', () => {
    expect(isProjectConnectorKind('not-a-connector')).toBe(false);
    expect(isProjectConnectorKind(null)).toBe(false);
    expect(isProjectConnectorKind(undefined)).toBe(false);
  });
});
