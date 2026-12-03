import { afterEach, describe, expect, it, vi } from 'vitest';
import { combineAbortSignals } from './abort-signals.js';

afterEach(() => vi.restoreAllMocks());

describe('combineAbortSignals', () => {
  it('returns the client signal when no gate signal is given', () => {
    const client = new AbortController().signal;
    expect(combineAbortSignals(client, null)).toBe(client);
    expect(combineAbortSignals(client, undefined)).toBe(client);
  });

  it('aborts when either source aborts', async () => {
    const client = new AbortController();
    const gate = new AbortController();
    const combined = combineAbortSignals(client.signal, gate.signal);

    gate.abort();
    expect(combined.aborted).toBe(true);

    const client2 = new AbortController();
    const gate2 = new AbortController();
    const combined2 = combineAbortSignals(client2.signal, gate2.signal);
    client2.abort();
    expect(combined2.aborted).toBe(true);
  });

  it('starts aborted when either source is already aborted', () => {
    const aborted = new AbortController();
    aborted.abort();
    expect(combineAbortSignals(new AbortController().signal, aborted.signal).aborted).toBe(true);
  });

  it('uses the platform AbortSignal.any path when available', () => {
    const spy = vi.spyOn(AbortSignal, 'any');
    combineAbortSignals(new AbortController().signal, new AbortController().signal);
    expect(spy).toHaveBeenCalledOnce();
  });
});
