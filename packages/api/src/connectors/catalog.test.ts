import { describe, expect, it } from 'vitest';
import { projectConnectorKinds, isProjectConnectorKind } from './catalog.js';
describe('projectConnectorKinds', () => {
  it('is the single supported vendor set for API and clients', () => {
    expect(projectConnectorKinds).toEqual(['github', 'gitlab', 'linear', 'jira', 'huggingface']);
    for (const kind of projectConnectorKinds) expect(isProjectConnectorKind(kind)).toBe(true);
    for (const kind of ['gateway', 'future-crm', null, 1])
      expect(isProjectConnectorKind(kind)).toBe(false);
  });
});
