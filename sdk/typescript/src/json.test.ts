import { describe, expect, it } from 'vitest';
import { computeActionHash } from './action-hash.js';
import { normalizeJson, stringifyJson } from './json.js';
import { assistantMessage, userMessage } from './transcript.js';

describe('json 规范化与序列化', () => {
  it('规范化时忽略 undefined 对象属性并稳定排序 key', () => {
    const normalized = normalizeJson({ b: 1, a: undefined, nested: { z: true, a: [1, null] } });
    expect(normalized).toEqual({ b: 1, nested: { z: true, a: [1, null] } });
    expect(stringifyJson(normalized)).toBe('{"b":1,"nested":{"a":[1,null],"z":true}}');
  });

  it('拒绝非 JSON 值', () => {
    expect(() => normalizeJson(new Date())).toThrow(
      expect.objectContaining({ code: 'invalid_request' }),
    );
    expect(() => normalizeJson([undefined])).toThrow(
      expect.objectContaining({ code: 'invalid_request' }),
    );
    expect(() => normalizeJson(Number.NaN)).toThrow(
      expect.objectContaining({ code: 'invalid_request' }),
    );
    expect(() => normalizeJson(1n)).toThrow(expect.objectContaining({ code: 'invalid_request' }));
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => normalizeJson(cyclic)).toThrow(
      expect.objectContaining({ code: 'invalid_request' }),
    );
  });

  it('规范化保留 __proto__ 自有键且不污染原型', () => {
    const parsed = JSON.parse('{"__proto__":{"polluted":true},"a":1}') as unknown;
    const normalized = normalizeJson(parsed);
    expect(stringifyJson(normalized)).toBe('{"__proto__":{"polluted":true},"a":1}');
    expect((Object.prototype as { polluted?: unknown }).polluted).toBeUndefined();
  });

  it('action hash 与发送的规范化值一致', async () => {
    const hash = await computeActionHash({
      kind: 'shell',
      name: '  Bash  ',
      arguments: { command: 'npm test', env: { Z: 1, A: 2 } },
    });
    expect(hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    const trimmed = await computeActionHash({
      kind: 'shell',
      name: 'Bash',
      arguments: { env: { A: 2, Z: 1 }, command: 'npm test' },
    });
    expect(hash).toBe(trimmed);
  });

  it('transcript 助手函数生成统一 TranscriptEntry', () => {
    expect(userMessage('hi')).toEqual({ kind: 'user', source: 'root_user', text: 'hi' });
    expect(userMessage('hi', { id: 'm1', source: 'automation' })).toEqual({
      kind: 'user',
      source: 'automation',
      text: 'hi',
      id: 'm1',
    });
    expect(assistantMessage('sure', { id: 'm2' })).toEqual({
      kind: 'assistant',
      text: 'sure',
      id: 'm2',
    });
  });
});
