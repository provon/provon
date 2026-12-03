import { describe, expect, it } from 'vitest';
import { HostedToolRegistry } from './registry.js';

describe('HostedToolRegistry', () => {
  it('exposes only explicitly registered read-only capabilities', () => {
    const registry = new HostedToolRegistry();
    expect(registry.list()).toEqual([]);
    registry.register(
      {
        name: 'traces.read',
        title: 'Read traces',
        description: 'List recent traces',
        inputSchema: { type: 'object', properties: { limit: { type: 'number' } } },
      },
      async () => ({ content: [], isError: false }),
    );
    registry.register(
      {
        name: 'findings.read',
        title: 'Read findings',
        description: 'List findings',
        inputSchema: { type: 'object', properties: {} },
      },
      async () => ({ content: [], isError: false }),
    );
    expect(registry.list().map((tool) => tool.name)).toEqual(['traces.read', 'findings.read']);
    expect(registry.has('traces.read')).toBe(true);
    expect(registry.has('nope')).toBe(false);
    expect(registry.get('findings.read')?.title).toBe('Read findings');
  });
});
