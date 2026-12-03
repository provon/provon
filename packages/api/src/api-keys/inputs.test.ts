import { describe, expect, it } from 'vitest';
import { WorkspaceValidationError } from '@provon/tenancy/workspace-store';
import { createProjectApiKeyInput } from './inputs.js';

describe('createProjectApiKeyInput', () => {
  it('normalizes the name and deduplicates valid capabilities', () => {
    expect(
      createProjectApiKeyInput({
        name: 'Production',
        capabilities: ['gateway:invoke', 'gateway:invoke', 'telemetry:read'],
      }),
    ).toEqual({
      name: 'Production',
      capabilities: ['gateway:invoke', 'telemetry:read'],
    });
  });

  it('rejects non-string capability entries', () => {
    expect(() => createProjectApiKeyInput({ capabilities: ['gateway:invoke', 1] })).toThrow(
      WorkspaceValidationError,
    );
  });

  it('rejects unknown capabilities', () => {
    expect(() => createProjectApiKeyInput({ capabilities: ['gateway:admin'] })).toThrow(
      WorkspaceValidationError,
    );
  });
});
