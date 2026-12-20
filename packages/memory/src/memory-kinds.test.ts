import { describe, expect, it } from 'vitest';
import { matchMemoryKindToken } from './memory-kinds.js';

describe('matchMemoryKindToken', () => {
  it('accepts canonical keys', () => {
    expect(matchMemoryKindToken('workflow')).toBe('workflow');
    expect(matchMemoryKindToken('architecture_decision')).toBe('architecture_decision');
  });

  it('accepts case, whitespace and hyphen variants', () => {
    expect(matchMemoryKindToken('Workflow')).toBe('workflow');
    expect(matchMemoryKindToken('PROJECT-CONVENTION')).toBe('project_convention');
    expect(matchMemoryKindToken('  user   preference ')).toBe('user_preference');
  });

  it('accepts human labels', () => {
    expect(matchMemoryKindToken('Project convention')).toBe('project_convention');
    expect(matchMemoryKindToken('Environment Fact')).toBe('environment_fact');
  });

  it('returns null for ordinary words and empty input', () => {
    expect(matchMemoryKindToken('release')).toBeNull();
    expect(matchMemoryKindToken('')).toBeNull();
  });
});
