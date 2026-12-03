import { describe, expect, it } from 'vitest';
import { buildMcpToolExamplePrompts } from './mcp-tool-examples';

describe('MCP tool example prompts', () => {
  it('builds at most three prompts from tool descriptions', () => {
    expect(
      buildMcpToolExamplePrompts('Acme MCP', [
        { name: 'search', title: 'Search', description: 'Find relevant records.' },
        { name: 'read', title: 'Read record', description: '' },
        { name: 'archive', title: '', description: '' },
        { name: 'ignored', title: 'Ignored', description: 'Should not be included.' },
      ]),
    ).toEqual([
      'Use search from Acme MCP to find relevant records.',
      'Use read from Acme MCP to read record.',
      'Use archive from Acme MCP to archive.',
    ]);
  });
});
