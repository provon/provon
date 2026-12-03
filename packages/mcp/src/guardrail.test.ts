import { describe, expect, it } from 'vitest';
import { createMcpGuardrail, DEFAULT_MCP_GUARDRAIL_LIMITS } from './guardrail.js';
import type { McpToolRecord } from './tools.js';

const tool: McpToolRecord = {
  normalizedToolName: 'getWeather',
  title: 'Get weather',
  description: '',
  inputSchema: { type: 'object' },
};

describe('createMcpGuardrail (fail-closed)', () => {
  it('allows benign, within-budget arguments and output', async () => {
    const g = createMcpGuardrail();
    await expect(g.scanInput(tool, { city: 'Beijing' })).resolves.toEqual({ allowed: true });
    await expect(
      g.scanOutput({ content: [{ type: 'text', text: 'sunny' }], isError: false }),
    ).resolves.toEqual({ allowed: true });
  });

  it('denies arguments that embed credential-shaped fields, even nested', async () => {
    const g = createMcpGuardrail();
    const direct = await g.scanInput(tool, { authorization: 'Bearer xyz' });
    expect(direct.allowed).toBe(false);
    expect(direct.reason).toContain("'authorization'");

    const nested = await g.scanInput(tool, { user: { apiKey: 'sk-live' } });
    expect(nested.allowed).toBe(false);
    expect(nested.reason).toContain('user.apiKey');
  });

  it('denies oversized arguments', async () => {
    const g = createMcpGuardrail({ limits: { maxInputBytes: 32 } });
    const big = { padding: 'x'.repeat(1000) };
    const result = await g.scanInput(tool, big);
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('exceeding the 32-byte');
  });

  it('denies oversized output and provides a redacted fallback', async () => {
    const g = createMcpGuardrail({ limits: { maxOutputBytes: 48 } });
    const result = await g.scanOutput({
      content: [{ type: 'text', text: 'y'.repeat(500) }],
      isError: false,
    });
    expect(result.allowed).toBe(false);
    expect(result.redacted).toBeDefined();
  });

  it('fails closed on non-serializable input', async () => {
    const g = createMcpGuardrail();
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    const result = await g.scanInput(tool, cyclic);
    expect(result.allowed).toBe(false);
  });

  it('rejects nonsensical limits at composition time', () => {
    expect(() => createMcpGuardrail({ limits: { maxInputBytes: 0 } })).toThrow();
    expect(() => createMcpGuardrail({ limits: { maxOutputBytes: -1 } })).toThrow();
  });

  it('exposes the default budget constants', () => {
    expect(DEFAULT_MCP_GUARDRAIL_LIMITS.maxInputBytes).toBeGreaterThan(0);
    expect(DEFAULT_MCP_GUARDRAIL_LIMITS.maxOutputBytes).toBeGreaterThan(
      DEFAULT_MCP_GUARDRAIL_LIMITS.maxInputBytes,
    );
  });
});
