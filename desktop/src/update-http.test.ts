import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClientRequest } from 'electron';
import {
  DEFAULT_UPDATE_HTTP_IDLE_TIMEOUT_MS,
  resolveUpdateHttpIdleTimeout,
  UpdateHttpExecutor,
} from './update-http.js';

describe('resolveUpdateHttpIdleTimeout', () => {
  it('defaults to a bounded idle deadline and accepts explicit milliseconds', () => {
    expect(resolveUpdateHttpIdleTimeout({})).toBe(DEFAULT_UPDATE_HTTP_IDLE_TIMEOUT_MS);
    expect(
      resolveUpdateHttpIdleTimeout({ PROVON_DESKTOP_UPDATE_HTTP_IDLE_TIMEOUT_MS: '1500' }),
    ).toBe(1500);
  });

  it.each(['', '0', '999', '1.5', '2147483648', 'Infinity', '-1'])(
    'rejects invalid value %s',
    (value) => {
      expect(() =>
        resolveUpdateHttpIdleTimeout({ PROVON_DESKTOP_UPDATE_HTTP_IDLE_TIMEOUT_MS: value }),
      ).toThrow(/integer/);
    },
  );
});

describe('UpdateHttpExecutor', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function fixture() {
    const request = Object.assign(new EventEmitter(), {
      abort: vi.fn(() => {
        request.emit('abort');
      }),
    });
    const reject = vi.fn();
    new UpdateHttpExecutor(1000).addErrorAndTimeoutHandlers(
      request as unknown as ClientRequest,
      reject,
    );
    return { request, reject };
  }

  it('times out a request that never receives response headers', async () => {
    const { request, reject } = fixture();
    await vi.advanceTimersByTimeAsync(1000);
    expect(reject).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'ETIMEDOUT' }));
    expect(request.abort).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('refreshes the deadline on response bytes instead of timing out an active download', async () => {
    const { request, reject } = fixture();
    const response = new EventEmitter();
    request.emit('response', response as never);
    for (let index = 0; index < 4; index++) {
      await vi.advanceTimersByTimeAsync(900);
      response.emit('data', Buffer.from('chunk'));
    }
    expect(reject).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(reject).toHaveBeenCalledOnce();
    expect(response.listenerCount('data')).toBe(0);
    expect(response.listenerCount('end')).toBe(0);
    expect(response.listenerCount('error')).toBe(0);
  });

  it.each(['abort', 'error'])('stops the deadline on request %s', async (event) => {
    const { request, reject } = fixture();
    request.emit(event, new Error('transport failure'));
    const rejected = reject.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(request.abort).not.toHaveBeenCalled();
    expect(reject).toHaveBeenCalledTimes(rejected);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps waiting for headers after the request writable side finishes', async () => {
    const { request, reject } = fixture();
    request.emit('finish');
    request.emit('close');
    await vi.advanceTimersByTimeAsync(1000);
    expect(reject).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'ETIMEDOUT' }));
  });

  it('clears the deadline when the response ends before download verification', async () => {
    const { request, reject } = fixture();
    const response = new EventEmitter();
    request.emit('response', response as never);
    response.emit('end');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reject).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([0, 999, 1.5, Number.NaN, 2_147_483_648])('rejects invalid idle timeout %s', (value) => {
    expect(() => new UpdateHttpExecutor(value)).toThrow(/idle timeout/);
  });
});
