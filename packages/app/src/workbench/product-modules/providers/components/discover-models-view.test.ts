import { describe, expect, it } from 'vitest';
import {
  buildDiscoveryRows,
  chunkModelIds,
  discoverySelectionSummary,
  formatDiscoveryErrorMessage,
  isModelAdded,
  mergeManualModels,
  selectedNewModelIds,
  setDiscoveryRowsSelected,
} from './discover-models-view';
import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
import type { GatewayProviderOption } from '$lib/gateway/provider-catalog';

function keyWith(
  bindings: Array<{ gatewayModelId: string; enabled: boolean }>,
): GatewayProviderKeyManagementRecord {
  return { modelBindings: bindings } as unknown as GatewayProviderKeyManagementRecord;
}

const provider = {
  value: 'openai',
  models: [{ id: 'gpt-catalog' }],
} as unknown as GatewayProviderOption;

describe('discover-models-view', () => {
  it('treats catalog models as added in All mode', () => {
    const key = keyWith([]);
    expect(isModelAdded(key, provider, 'gpt-catalog')).toBe(true);
    expect(isModelAdded(key, provider, 'gpt-new')).toBe(false);
  });

  it('uses enabled bindings in Specific mode', () => {
    const key = keyWith([{ gatewayModelId: 'gpt-bound', enabled: true }]);
    expect(isModelAdded(key, provider, 'gpt-bound')).toBe(true);
    expect(isModelAdded(key, provider, 'gpt-catalog')).toBe(false);
  });

  it('deduplicates discovered rows and marks added state', () => {
    const key = keyWith([]);
    const rows = buildDiscoveryRows(
      [{ id: 'gpt-catalog' }, { id: 'gpt-new', label: 'New' }, { id: 'gpt-new' }],
      key,
      provider,
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]!.added).toBe(true);
    expect(rows[1]).toMatchObject({ id: 'gpt-new', label: 'New', added: false });
  });

  it('merges manual ids without duplicates', () => {
    expect(mergeManualModels(['a', ' b ', 'A'], ['a'])).toEqual(['a', 'b']);
  });

  it('collects only selected, non-added rows plus manual ids', () => {
    const rows = [
      { id: 'gpt-new', label: 'gpt-new', added: false },
      { id: 'gpt-added', label: 'gpt-added', added: true },
    ];
    const selected = new Set(['gpt-new']);
    expect(selectedNewModelIds(rows, selected, ['manual-x'])).toEqual(['gpt-new', 'manual-x']);
  });
});

describe('formatDiscoveryErrorMessage', () => {
  it('extracts the OpenAI message and collapses the echoed masked key run', () => {
    const stars = '*'.repeat(120);
    const upstreamBody = JSON.stringify({
      error: {
        message: `Incorrect API key provided: {"apiKey${stars}"}\nYou can find your API key at https://platform.openai.com/account/api-keys.`,
        type: 'invalid_request_error',
        param: null,
        code: 'invalid_api_key',
      },
    });

    const formatted = formatDiscoveryErrorMessage(upstreamBody);

    expect(formatted).toContain('Incorrect API key provided');
    expect(formatted).toContain('You can find your API key at https://platform.openai.com');
    expect(formatted).toContain('(API key redacted)');
    expect(formatted).not.toContain('{');
    expect(formatted.match(/\*{4,}/)).toBeNull();
    expect(formatted.length).toBeLessThan(400);
  });

  it('unwraps a backend envelope whose message is itself the upstream JSON body', () => {
    const upstream = JSON.stringify({ error: { message: 'Upstream said no' } });
    const envelope = JSON.stringify({
      error: { code: 'GATEWAY_MODEL_DISCOVERY_FAILED', message: upstream },
    });

    expect(formatDiscoveryErrorMessage(envelope)).toBe('Upstream said no');
  });

  it('passes plain messages through and falls back for empty input', () => {
    expect(formatDiscoveryErrorMessage('Network timeout')).toBe('Network timeout');
    expect(formatDiscoveryErrorMessage('   ')).toBe('Model discovery failed.');
    expect(formatDiscoveryErrorMessage(null)).toBe('Model discovery failed.');
  });
});

describe('discovery selection helpers', () => {
  const rows = [
    { id: 'a', label: 'A', added: false },
    { id: 'b', label: 'B', added: false },
    { id: 'c', label: 'C', added: true },
  ];

  it('starts with nothing selected and reports an empty tri-state', () => {
    const summary = discoverySelectionSummary(rows, new Set());
    expect(summary).toEqual({
      selectableCount: 2,
      selectedCount: 0,
      allSelected: false,
      someSelected: false,
    });
  });

  it('reports some/all selection while ignoring locked added rows', () => {
    expect(discoverySelectionSummary(rows, new Set(['a']))).toMatchObject({
      selectedCount: 1,
      allSelected: false,
      someSelected: true,
    });
    const all = discoverySelectionSummary(rows, new Set(['a', 'b', 'c']));
    expect(all).toMatchObject({ selectedCount: 2, allSelected: true, someSelected: false });
  });

  it('selects and clears only selectable rows immutably', () => {
    const selected = setDiscoveryRowsSelected(rows, new Set(['a']), true);
    expect([...selected].sort()).toEqual(['a', 'b']);
    const cleared = setDiscoveryRowsSelected(rows, selected, false);
    expect(cleared.has('a')).toBe(false);
    expect(cleared.has('b')).toBe(false);
    // The original set is not mutated.
    expect(selected.has('a')).toBe(true);
  });
});

describe('chunkModelIds', () => {
  it('returns one empty batch for an empty list', () => {
    expect(chunkModelIds([])).toEqual([]);
  });

  it('splits into batches of at most 200 preserving order', () => {
    const ids = Array.from({ length: 465 }, (_, index) => `m-${index}`);
    const chunks = chunkModelIds(ids);
    expect(chunks).toHaveLength(3);
    expect(chunks[0]).toHaveLength(200);
    expect(chunks[1]).toHaveLength(200);
    expect(chunks[2]).toHaveLength(65);
    expect(chunks[0]![0]).toBe('m-0');
    expect(chunks[2]![64]).toBe('m-464');
  });

  it('honours a custom size and rejects non-positive sizes', () => {
    expect(chunkModelIds(['a', 'b', 'c'], 2).map((chunk) => chunk.length)).toEqual([2, 1]);
    expect(() => chunkModelIds(['a'], 0)).toThrow();
  });
});
